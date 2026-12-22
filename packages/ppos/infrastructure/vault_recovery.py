"""The key pair of the vault's way back in: X25519, HKDF-SHA256 and AES-256-GCM.

Every passphrase is locked with a new one-time key pair, so the public half can lock but not open.
Sealed data is: the public half of the one-time key (32 bytes), then the encrypted passphrase,
padded so that its length says little.
"""

from __future__ import annotations

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

_PAD = 256
_ONCE = bytes(12)  # every key locks exactly one message


def _key(shared: bytes, once: bytes, public: bytes, about: str) -> AESGCM:
    info = b"ppos vault recovery 1 " + about.encode()
    return AESGCM(HKDF(SHA256(), 32, salt=once + public, info=info).derive(shared))


class SealedBox:
    """Implements ``ports.RecoveryKeys``. ``about`` ties the data to one file and one save."""

    def new_private(self) -> bytes:
        return X25519PrivateKey.generate().private_bytes_raw()

    def public_of(self, private: bytes) -> bytes:
        return X25519PrivateKey.from_private_bytes(private).public_key().public_bytes_raw()

    def seal(self, public: bytes, data: bytes, about: str) -> bytes:
        one_time = X25519PrivateKey.generate()
        once = one_time.public_key().public_bytes_raw()
        key = _key(
            one_time.exchange(X25519PublicKey.from_public_bytes(public)), once, public, about
        )
        plain = len(data).to_bytes(4, "big") + data
        return once + key.encrypt(_ONCE, plain + bytes(-len(plain) % _PAD), None)

    def unseal(self, private: bytes, sealed: bytes, about: str) -> bytes | None:
        """None: not made for this key, or changed since."""
        once = sealed[:32]
        try:
            shared = X25519PrivateKey.from_private_bytes(private).exchange(
                X25519PublicKey.from_public_bytes(once)
            )
            key = _key(shared, once, self.public_of(private), about)
            plain = key.decrypt(_ONCE, sealed[32:], None)
        except (InvalidTag, ValueError):
            return None
        return plain[4 : 4 + int.from_bytes(plain[:4], "big")]
