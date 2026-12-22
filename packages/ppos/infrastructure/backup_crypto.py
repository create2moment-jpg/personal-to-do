"""Passphrase encryption for backup archives.

Format 2, written since B-079 (all integers big-endian):
    magic  b"PPOSENC2"
    salt   16 bytes      Argon2id salt
    m, t, p              3 x uint32: memory in KiB, passes, lanes
    prefix 8 bytes       random nonce prefix
    then chunks: uint32 length | AES-256-GCM(ciphertext + tag)

Format 1 (b"PPOSENC1") is the same with scrypt and its n, r, p. It is no longer written, and
stays readable for ever.

Each chunk's nonce is prefix + uint32 counter, and its associated data binds
the header, the counter and a final-chunk flag: chunks cannot be reordered,
swapped between files, or cut off without the decryption failing.

Everything read from a file is checked before it is used: the cost settings against the limits in
``kdf``, and a chunk's length against the only size this app writes. A manipulated file gives an
error, never a crash or a full memory.
"""

from __future__ import annotations

import os
import struct
import unicodedata
from collections.abc import Iterator
from pathlib import Path
from typing import BinaryIO

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ppos.infrastructure.kdf import BACKUP_KDF, derive
from ppos.shared.errors import KdfError, PposError

# O_BINARY matters on Windows: without it os.write translates "\n" to "\r\n",
# which would corrupt encrypted output. It does not exist (and is not needed) on POSIX.
_WRITE_FLAGS = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0)

FAMILY = b"PPOSENC"  # every format starts with this, then one character for the version
MAGIC_SCRYPT = FAMILY + b"1"
MAGIC = FAMILY + b"2"
HEADER = 8 + 16 + 12 + 8
CHUNK = 1024 * 1024
TAG = 16
MIN_PASSPHRASE = 12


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


def encrypt_file(src: Path, dest: Path, passphrase: str) -> None:
    if len(passphrase) < MIN_PASSPHRASE:
        raise BackupCryptoError(f"use a passphrase of at least {MIN_PASSPHRASE} characters")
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
    if not magic.startswith(FAMILY) or (len(head) < HEADER and magic in (MAGIC, MAGIC_SCRYPT)):
        raise BackupCryptoError("not an encrypted Personal OS backup, or it is cut short")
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


def _read_chunks(fin: BinaryIO, aead: AESGCM, head: bytes) -> Iterator[bytes]:
    prefix = head[-8:]
    counter = 0
    size_raw = fin.read(4)
    while True:
        if len(size_raw) < 4:
            raise BackupCryptoError("the encrypted backup is incomplete")
        size = struct.unpack(">I", size_raw)[0]
        if not TAG <= size <= CHUNK + TAG:
            raise BackupCryptoError("the encrypted backup is damaged or was altered")
        sealed = fin.read(size)
        size_raw = fin.read(4)
        last = not size_raw
        try:
            plain = aead.decrypt(
                prefix + struct.pack(">I", counter), sealed, _aad(head, counter, last)
            )
        except (InvalidTag, ValueError) as exc:
            raise BackupCryptoError("wrong passphrase, or the backup was altered") from exc
        yield plain
        if last:
            return
        counter += 1
