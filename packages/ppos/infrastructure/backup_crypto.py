"""Passphrase encryption for backup archives.

Format 2, written since B-079 (all integers big-endian):
    magic  b"PPOSENC2"
    salt   16 bytes      Argon2id salt
    m, t, p              3 x uint32: memory in KiB, passes, lanes
    prefix 8 bytes       random nonce prefix
    then chunks: uint32 length | AES-256-GCM(ciphertext + tag)

Format 1 (b"PPOSENC1") is the same with scrypt and its n, r, p. It is no longer written, and
stays readable for ever.

Format 3 (b"PPOSENC3") is for copies made while nobody is there to type the passphrase (B-084):
    magic  b"PPOSENC3"
    id     16 bytes      whose copies these are (the app deletes only its own old ones)
    salt   16 bytes, m, t, p as above
    keys   92 bytes      nonce | AES-256-GCM(X25519 private key + origin secret), opened by the
                         passphrase; everything before it is its associated data
    ephem  32 bytes      this file's X25519 public key
    prefix 8 bytes, then chunks as above
The content key comes from ephem x the key pair, and the origin secret. The computer that makes the
copies keeps the public key and the origin secret, not the private key: it can write copies, not
read them. Without the origin secret nobody can make a file that the passphrase would open.

Each chunk's nonce is prefix + uint32 counter, and its associated data binds
the header, the counter and a final-chunk flag: chunks cannot be reordered,
swapped between files, or cut off without the decryption failing.

Everything read from a file is checked before it is used: the cost settings against the limits in
``kdf``, and a chunk's length against the only size this app writes. A manipulated file gives an
error, never a crash or a full memory.
"""

from __future__ import annotations

import hashlib
import os
import struct
import unicodedata
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from ppos.infrastructure.kdf import BACKUP_KDF, derive
from ppos.shared.errors import KdfError, PposError

# O_BINARY matters on Windows: without it os.write translates "\n" to "\r\n",
# which would corrupt encrypted output. It does not exist (and is not needed) on POSIX.
_WRITE_FLAGS = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0)

FAMILY = b"PPOSENC"  # every format starts with this, then one character for the version
MAGIC_SCRYPT = FAMILY + b"1"
MAGIC = FAMILY + b"2"
MAGIC_COPY = FAMILY + b"3"
HEADER = 8 + 16 + 12 + 8
COPY_FIXED = 8 + 16 + 16 + 12  # format 3 up to the wrapped keys
COPY_BLOCK = COPY_FIXED + 12 + 64 + 16  # ... and with them: the same in every copy of one set-up
COPY_HEADER = COPY_BLOCK + 32 + 8
CHUNK = 1024 * 1024
TAG = 16
MIN_PASSPHRASE = 12


_WRONG = "wrong passphrase, or the file is damaged, was altered or is not fully downloaded yet"
_CUT = "the encrypted backup is incomplete: it is damaged or not fully downloaded yet"
_BAD = "the encrypted backup is damaged, was altered or is not fully downloaded yet"


class BackupCryptoError(PposError):
    """Wrong passphrase, or the encrypted file was damaged or altered."""


def is_encrypted(path: Path) -> bool:
    with path.open("rb") as fh:
        return fh.read(len(FAMILY)) == FAMILY


def _secret(passphrase: str) -> bytes:
    # The same words typed on another computer may arrive as other code points (macOS builds "é"
    # from two); a backup has to open there too. Format 1 took the text as it was typed.
    return unicodedata.normalize("NFC", passphrase).encode()


def _argon2(m: int, t: int, p: int) -> dict[str, object]:
    return {"alg": BACKUP_KDF["alg"], "memory_kib": m, "iterations": t, "lanes": p}


def _aad(header: bytes, counter: int, last: bool) -> bytes:
    return header + struct.pack(">I?", counter, last)


def check_passphrase(passphrase: str) -> None:
    if len(passphrase) < MIN_PASSPHRASE:
        raise BackupCryptoError(f"use a passphrase of at least {MIN_PASSPHRASE} characters")


def encrypt_file(src: Path, dest: Path, passphrase: str) -> None:
    check_passphrase(passphrase)
    salt, prefix = os.urandom(16), os.urandom(8)
    cost = (BACKUP_KDF["memory_kib"], BACKUP_KDF["iterations"], BACKUP_KDF["lanes"])
    header = MAGIC + salt + struct.pack(">III", *cost) + prefix
    aead = AESGCM(derive(_secret(passphrase), salt, _argon2(*cost)))
    fd = os.open(dest, _WRITE_FLAGS, 0o600)
    with src.open("rb") as fin, os.fdopen(fd, "wb") as fout:
        fout.write(header)
        _write_chunks(fin, fout, aead, header, prefix)


def _write_chunks(
    fin: BinaryIO, fout: BinaryIO, aead: AESGCM, header: bytes, prefix: bytes
) -> None:
    counter = 0
    block = fin.read(CHUNK)
    while True:
        nxt = fin.read(CHUNK)
        last = not nxt
        sealed = aead.encrypt(
            prefix + struct.pack(">I", counter), block, _aad(header, counter, last)
        )
        fout.write(struct.pack(">I", len(sealed)) + sealed)
        if last:
            return
        block, counter = nxt, counter + 1


def _open_header(fin: BinaryIO, passphrase: str) -> tuple[bytes, AESGCM]:
    """Read the header; returns it (it is bound to every chunk) and the content cipher."""
    head = fin.read(HEADER)
    magic = head[: len(MAGIC)]
    if magic == MAGIC_COPY:
        head += fin.read(COPY_HEADER - HEADER)
        if len(head) < COPY_HEADER:
            raise BackupCryptoError(_CUT)
        private, origin = open_copy_keys(head[:COPY_BLOCK], passphrase)
        ephemeral = head[COPY_BLOCK : COPY_BLOCK + 32]
        return head, AESGCM(_copy_key(private, ephemeral, ephemeral, origin))
    if not magic.startswith(FAMILY) or (len(head) < HEADER and magic in (MAGIC, MAGIC_SCRYPT)):
        raise BackupCryptoError(
            "not an encrypted Personal OS backup, or it is damaged or not fully downloaded yet"
        )
    if magic not in (MAGIC, MAGIC_SCRYPT):
        raise BackupCryptoError(
            "this encrypted backup was made by a newer version of the app (or is damaged); "
            "update the app first"
        )
    salt, cost = head[8:24], struct.unpack(">III", head[24:36])
    try:
        if magic == MAGIC:
            key = derive(_secret(passphrase), salt, _argon2(*cost))
        else:
            key = derive(passphrase.encode(), salt, dict(zip("nrp", cost, strict=True)))
    except KdfError as exc:
        raise BackupCryptoError(
            "the header of this encrypted backup is damaged or was altered; try another copy"
        ) from exc
    return head, AESGCM(key)


def decrypt_file(src: Path, dest: Path, passphrase: str) -> None:
    with src.open("rb") as fin:
        head, aead = _open_header(fin, passphrase)
        fd = os.open(dest, _WRITE_FLAGS, 0o600)
        with os.fdopen(fd, "wb") as fout:
            for plain in _read_chunks(fin, aead, head):
                fout.write(plain)


def opens_to(src: Path, passphrase: str, sha256: str) -> bool:
    """Does this file open with the passphrase, to exactly the file with this check sum?"""
    digest = hashlib.sha256()
    try:
        with src.open("rb") as fin:
            head, aead = _open_header(fin, passphrase)
            for plain in _read_chunks(fin, aead, head):
                digest.update(plain)
    except BackupCryptoError:
        return False
    return digest.hexdigest() == sha256


def _read_chunks(fin: BinaryIO, aead: AESGCM, head: bytes) -> Iterator[bytes]:
    prefix = head[-8:]
    counter = 0
    size_raw = fin.read(4)
    while True:
        if len(size_raw) < 4:
            raise BackupCryptoError(_CUT)
        size = struct.unpack(">I", size_raw)[0]
        if not TAG <= size <= CHUNK + TAG:
            raise BackupCryptoError(_BAD)
        sealed = fin.read(size)
        size_raw = fin.read(4)
        last = not size_raw
        try:
            plain = aead.decrypt(
                prefix + struct.pack(">I", counter), sealed, _aad(head, counter, last)
            )
        except (InvalidTag, ValueError) as exc:
            raise BackupCryptoError(_WRONG) from exc
        yield plain
        if last:
            return
        counter += 1


# ------------------------------------------------- copies made without the passphrase (format 3)
@dataclass(frozen=True)
class CopyKeys:
    """What the computer keeps to write copies on its own. It cannot open them again."""

    block: bytes  # the fixed start of every copy, with the private key wrapped by the passphrase
    public: bytes
    origin: bytes

    @property
    def set_id(self) -> bytes:
        return self.block[8:24]


@dataclass(frozen=True)
class SealedCopy:
    """What is needed to prove a copy that was just written (kept in memory only)."""

    head: bytes
    key: bytes
    digest: bytes


def _copy_key(private: bytes, peer: bytes, ephemeral: bytes, origin: bytes) -> bytes:
    own = X25519PrivateKey.from_private_bytes(private)
    try:
        shared = own.exchange(X25519PublicKey.from_public_bytes(peer))
    except ValueError as exc:  # a point that would make the result predictable
        raise BackupCryptoError(_BAD) from exc
    return HKDF(
        algorithm=hashes.SHA256(), length=32, salt=ephemeral, info=b"ppos backup copy v3"
    ).derive(shared + origin)


def create_copy_keys(passphrase: str, set_id: bytes) -> CopyKeys:
    check_passphrase(passphrase)
    pair, origin, salt = X25519PrivateKey.generate(), os.urandom(32), os.urandom(16)
    cost = (BACKUP_KDF["memory_kib"], BACKUP_KDF["iterations"], BACKUP_KDF["lanes"])
    fixed = MAGIC_COPY + set_id + salt + struct.pack(">III", *cost)
    kek = derive(_secret(passphrase), salt, _argon2(*cost))
    nonce = os.urandom(12)
    wrapped = nonce + AESGCM(kek).encrypt(nonce, pair.private_bytes_raw() + origin, fixed)
    keys = CopyKeys(fixed + wrapped, pair.public_key().public_bytes_raw(), origin)
    if open_copy_keys(keys.block, passphrase) != (pair.private_bytes_raw(), origin):
        raise BackupCryptoError("the new keys could not be checked; nothing was changed")
    return keys


def open_copy_keys(block: bytes, passphrase: str) -> tuple[bytes, bytes]:
    """The private key and the origin secret, from the start of any copy and the passphrase."""
    salt, cost = block[24:40], struct.unpack(">III", block[40:COPY_FIXED])
    wrapped = block[COPY_FIXED:COPY_BLOCK]
    try:
        kek = derive(_secret(passphrase), salt, _argon2(*cost))
        plain = AESGCM(kek).decrypt(wrapped[:12], wrapped[12:], block[:COPY_FIXED])
    except KdfError as exc:
        raise BackupCryptoError(
            "the header of this encrypted backup is damaged or was altered; try another copy"
        ) from exc
    except InvalidTag as exc:
        raise BackupCryptoError(_WRONG) from exc
    return plain[:32], plain[32:]


def copy_size(plain: int) -> int:
    """How big the copy of a file of ``plain`` bytes will be."""
    return COPY_HEADER + plain + max(1, -(-plain // CHUNK)) * (4 + TAG)


def write_copy(src: Path, fout: BinaryIO, keys: CopyKeys) -> SealedCopy:
    ephemeral = X25519PrivateKey.generate()
    public = ephemeral.public_key().public_bytes_raw()
    key = _copy_key(ephemeral.private_bytes_raw(), keys.public, public, keys.origin)
    prefix = os.urandom(8)
    head = keys.block + public + prefix
    digest = hashlib.sha256()
    with src.open("rb") as fin:
        for block in iter(lambda: fin.read(CHUNK), b""):
            digest.update(block)
        fin.seek(0)
        fout.write(head)
        _write_chunks(fin, fout, AESGCM(key), head, prefix)
    return SealedCopy(head, key, digest.digest())


def copy_is_good(fin: BinaryIO, sealed: SealedCopy) -> bool:
    """Read a finished copy back: does it hold exactly what was meant to be in it?"""
    if fin.read(COPY_HEADER) != sealed.head:
        return False
    digest = hashlib.sha256()
    try:
        for plain in _read_chunks(fin, AESGCM(sealed.key), sealed.head):
            digest.update(plain)
    except BackupCryptoError:
        return False
    return digest.digest() == sealed.digest


def copy_set_id(fin: BinaryIO) -> bytes | None:
    """Whose copy is this? None when it is not a copy of this kind."""
    head = fin.read(24)
    return head[8:] if len(head) == 24 and head.startswith(MAGIC_COPY) else None
