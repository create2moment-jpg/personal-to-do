"""Settings and the private-data boundary.

All private runtime data lives under ``LOCAL_DATA_DIR`` (default
``~/PersonalProductivityData``), which must be *outside* the source repository.
"""

from __future__ import annotations

import os
import stat
from pathlib import Path

from dotenv import dotenv_values
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from ppos.shared.errors import DataBoundaryError

# packages/ppos/infrastructure/config.py -> repository root
REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MIGRATIONS_DIR = REPO_ROOT / "migrations"


def user_config_dir() -> Path:
    """Per-user settings folder: %APPDATA%/PersonalOS on Windows, else ~/.config/ppos."""
    if os.name == "nt":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "PersonalOS"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "ppos"


def env_files() -> tuple[Path, ...]:
    """Where settings files are read from, never the current directory.

    Later files win: the per-user file, then the install folder's ``.env`` (written by
    ``scripts/install.py``), then ``PPOS_ENV_FILE`` if set. Real environment variables beat all.
    """
    files = [user_config_dir() / ".env", REPO_ROOT / ".env"]
    if os.environ.get("PPOS_ENV_FILE"):
        files.append(Path(os.environ["PPOS_ENV_FILE"]).expanduser())
    return tuple(files)


DATA_SUBDIRS = (
    "db",
    "notes",
    "documents",
    "boards",
    "indexes",
    "cache",
    "ai",
    "backups",
    "config",
    "exports",
    "vault",  # passwords and keys, age-encrypted (docs/specs/vault.md)
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PPOS_", env_file=env_files(), extra="ignore")

    local_data_dir: Path = Field(default_factory=lambda: Path.home() / "PersonalProductivityData")
    host: str = "127.0.0.1"
    port: int = 8765
    default_capacity_minutes: int = 360
    note_snapshot_interval_seconds: int = 120
    auto_migrate: bool = False
    migrations_dir: Path = DEFAULT_MIGRATIONS_DIR
    web_dist_dir: Path = REPO_ROOT / "apps" / "web" / "dist"
    # Extra web origins that may call the API from another origin (CORS) and send changes. Empty by
    # default: another port on localhost (a dev server, any local web page) is a foreign site.
    cors_origins: list[str] = []
    # Development only (PPOS_DEV=true): also trust the Vite dev server (never for real use).
    dev: bool = False
    # Local access protection (threat model T4/T5). Turn off only for debugging.
    auth: bool = True
    api_token: str = ""  # fixed token (automation, tests); else generated in config/api_token
    allowed_hosts: list[str] = []  # extra host names that may reach the app (e.g. a VPN name)
    # A browser gets access only through a one-time pairing link (`ppos serve` opens it for you;
    # `ppos pair` prints a new one), so other users of this computer cannot simply open the page.
    # false = the page gets the API token as a cookie on loopback (tests, throw-away setups).
    require_pairing: bool = True
    # A second place for backups, outside the data folder (a disk failure then loses only one copy).
    backup_dir: Path | None = None
    log_level: str = "INFO"
    # Local AI (Phase 5 slice). Off unless a provider and model are set.
    llm_provider: str = "none"  # none | ollama | openai_compatible
    llm_base_url: str = ""
    llm_model: str = ""
    llm_embedding_model: str = ""  # enables search by meaning (local /v1/embeddings)
    llm_timeout_seconds: float = 120
    llm_temperature: float = 0.3
    llm_max_tokens: int = 1200
    llm_allow_remote: bool = False  # never send private data off-machine by default
    prompts_dir: Path = REPO_ROOT / "prompts"
    # OCR for scanned PDFs, used only when Tesseract + Poppler are installed locally.
    ocr_enabled: bool = True
    ocr_lang: str = "eng"  # Tesseract language(s), e.g. eng+deu
    # Speaking instead of typing: whisper.cpp's program and a model file, both put there by you.
    speech_program: str = ""  # else whisper-cli (or whisper-cpp) on the PATH
    speech_model: Path | None = None  # else a ggml-*.bin in ~/.local/share/ppos-speech
    # Escape hatch for unusual layouts; never enable for real personal data.
    allow_data_dir_in_repo: bool = False

    @field_validator("backup_dir", mode="after")
    @classmethod
    def _expand_backup(cls, value: Path | None) -> Path | None:
        return value.expanduser().resolve() if value else None

    @field_validator("local_data_dir", mode="after")
    @classmethod
    def _expand(cls, value: Path) -> Path:
        return value.expanduser().resolve()

    @property
    def trusted_origins(self) -> list[str]:
        """Origins other than the server's own that may call it: the configured ones, plus the Vite
        dev server's only when `PPOS_DEV` is on."""
        dev = ["http://127.0.0.1:5173", "http://localhost:5173"] if self.dev else []
        return [*self.cors_origins, *(o for o in dev if o not in self.cors_origins)]

    def trust_warnings(self) -> list[str]:
        """Settings that open the app up beyond a normal install (start-up and doctor show them)."""
        out: list[str] = []
        if self.dev:
            out.append(
                "PPOS_DEV is on: pages served from http://localhost:5173 and 127.0.0.1:5173 (the "
                "Vite dev server) may change your data. Turn it off (remove it from .env) unless "
                "you are developing Personal OS."
            )
        if self.cors_origins:
            out.append(
                "PPOS_CORS_ORIGINS lists other sites that may change your data: "
                + ", ".join(self.cors_origins)
            )
        if self.auth and not self.require_pairing:
            out.append(
                "PPOS_REQUIRE_PAIRING is off: every page this server serves to this computer "
                "signs in without pairing. Meant for tests and throw-away setups only."
            )
        return out

    @property
    def db_path(self) -> Path:
        return self.local_data_dir / "db" / "ppos.sqlite3"

    @property
    def backups_dir(self) -> Path:
        """PPOS_BACKUP_DIR (a USB drive; not encrypted there) if set, else the data folder."""
        return self.backup_dir if self.backup_dir else self.local_data_dir / "backups"


def old_data_dir_name_only() -> str | None:
    """Where ``LOCAL_DATA_DIR`` is set while ``PPOS_LOCAL_DATA_DIR`` is nowhere (names in any
    letter case, as settings are read). The old name is not read, so another folder would be used
    than the one meant."""
    places: list[tuple[str, dict[str, str | None]]] = [("in the environment", dict(os.environ))]
    files = Settings.model_config.get("env_file") or ()
    for path in (files,) if isinstance(files, (str, Path)) else files:
        if Path(path).is_file():
            places.append((f"in {path}", dotenv_values(path)))
    old = None
    for where, values in places:
        names = {name.upper() for name, value in values.items() if value}
        if "PPOS_LOCAL_DATA_DIR" in names:
            return None
        if old is None and "LOCAL_DATA_DIR" in names:
            old = where
    return old


def is_inside(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
    except ValueError:
        return False
    return True


def enforce_data_boundary(settings: Settings, repo_root: Path = REPO_ROOT) -> None:
    """Refuse to run with private data inside (or containing) the repository."""
    data_dir = settings.local_data_dir
    if settings.allow_data_dir_in_repo:
        return
    if is_inside(data_dir, repo_root):
        raise DataBoundaryError(
            f"PPOS_LOCAL_DATA_DIR {data_dir} is inside the source repository {repo_root}. "
            "Private data must live outside Git; set PPOS_LOCAL_DATA_DIR elsewhere."
        )
    if is_inside(repo_root, data_dir):
        raise DataBoundaryError(
            f"The source repository {repo_root} is inside PPOS_LOCAL_DATA_DIR {data_dir}. "
            "Keep code and private data physically separate."
        )


def ensure_data_dir(settings: Settings) -> Path:
    """Create the private data layout with owner-only permissions."""
    enforce_data_boundary(settings)
    root = settings.local_data_dir
    root.mkdir(parents=True, exist_ok=True)
    for sub in DATA_SUBDIRS:
        (root / sub).mkdir(exist_ok=True)
    if os.name == "posix":
        for path in (root, *(root / s for s in DATA_SUBDIRS)):
            if path.name == "vault" and path.is_symlink():
                continue  # refused by the vault itself; not our folder to change
            path.chmod(stat.S_IRWXU)  # 0o700: least privilege
    marker = root / "README.txt"
    if not marker.exists():
        marker.write_text(
            "Private data for Personal Productivity & AI OS.\n"
            "Do NOT place this directory inside a Git repository.\n"
            "Back up with `ppos backup`; restore with `ppos restore`.\n",
            encoding="utf-8",
        )
    return root
