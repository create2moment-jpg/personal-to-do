"""Explicit error taxonomy. Presentation maps these to HTTP status codes."""


class PposError(Exception):
    """Base class for all expected application errors."""


class ValidationError(PposError):
    """Input violates a domain rule."""


class ReadingStoppedError(ValidationError):
    """A reading was given up, not failed: it can be tried again."""


class KdfError(ValidationError):
    """Stored password settings (KDF parameters) are damaged, out of bounds or unsupported."""


class KdfUnavailableError(PposError):
    """This computer cannot do the computation (old library, too little free memory)."""


class NotFoundError(PposError):
    """Requested entity does not exist."""

    def __init__(self, entity: str, entity_id: str) -> None:
        super().__init__(f"{entity} {entity_id!r} not found")
        self.entity = entity
        self.entity_id = entity_id


class ConflictError(PposError):
    """Operation conflicts with current state (e.g. dependency cycle)."""


class BusyError(ConflictError):
    """Something that runs one at a time is running."""


class ChangedElsewhereError(ConflictError):
    """The text a save was typed over is no longer what is stored."""


class AlreadySavedError(ConflictError):
    """This very save arrived before. What is stored now may be newer, so nothing is written."""


class KeptAsCopyError(ConflictError):
    """A line for a note was put away as a locked copy: it is not written into the note."""


class ValueConflictError(ConflictError):
    """A property value was not what the caller was about to replace; ``value`` is what it is."""

    def __init__(self, message: str, value: object) -> None:
        super().__init__(message)
        self.value = value


class GoneError(PposError):
    """It was done, but what it was done to is deleted now."""


class DataBoundaryError(PposError):
    """Private data location is unsafe (e.g. inside the source repository)."""


class MigrationRequiredError(PposError):
    """Database has pending migrations that must be applied explicitly."""


class LockedError(PposError):
    """The content is locked: unlock with the password first."""


class TooManyAttemptsError(PposError):
    """Too many wrong passwords in a row: wait before trying again."""
