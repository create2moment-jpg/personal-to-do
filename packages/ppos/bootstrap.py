"""Composition root: wires settings, infrastructure and application services."""

from __future__ import annotations

import logging
import shutil
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from datetime import date, timedelta

from ppos.ai.output import clean_improved, parse_change_notes
from ppos.ai.prompts import load_template
from ppos.ai.provider import MAX_ANSWER_CHARS, build_provider, is_local
from ppos.ai.runtime import AIRuntime, env_config
from ppos.application.ask import AskService
from ppos.application.ask_steps import AskStepService
from ppos.application.ask_veil import veil_now
from ppos.application.assistant import AssistantService
from ppos.application.board_outcomes import BoardOutcomeService
from ppos.application.boards import BoardService
from ppos.application.book import BookService
from ppos.application.brainstorm import BrainstormService
from ppos.application.capture import CaptureService
from ppos.application.career import CareerService
from ppos.application.checklists import ChecklistService
from ppos.application.daily import DayService
from ppos.application.desktop_reminders import DesktopReminders
from ppos.application.diagram_assist import DiagramAssistService
from ppos.application.dialogue_period import PeriodService
from ppos.application.dialogues import DialogueService
from ppos.application.documents import DocumentService, Extractor, JobRunner
from ppos.application.drawings import DrawingService
from ppos.application.export_all import ExportAllService
from ppos.application.facts import FactService
from ppos.application.free_space import FreeSpace
from ppos.application.goals import GoalService
from ppos.application.habits import HabitService
from ppos.application.insights import InsightsService
from ppos.application.locking import LockService
from ppos.application.mandala import MandalaService
from ppos.application.meaning import MeaningMatcher
from ppos.application.meeting_notes import MeetingNoteService
from ppos.application.meetings import MeetingService
from ppos.application.minutes import MinutesService
from ppos.application.note_content import NoteContentService
from ppos.application.note_homes import NoteHomeService
from ppos.application.note_lines import NoteLineService
from ppos.application.note_marks import NoteMarksService
from ppos.application.note_properties import NotePropertyService
from ppos.application.note_restructure import NoteRestructureService
from ppos.application.note_tidy import NoteTidyService
from ppos.application.notes import LinkService, NoteService
from ppos.application.open_points import OpenPointsService
from ppos.application.people import PeopleService
from ppos.application.picture_text import PictureTextService
from ppos.application.pictures import LockedPictures
from ppos.application.planning import SprintService, WeekService
from ppos.application.ports import SearchHit, SearchWords
from ppos.application.preparation import PreparationService
from ppos.application.project_page import ProjectPageService
from ppos.application.prompt_run import PromptRunService
from ppos.application.renewals import RenewalService
from ppos.application.reviews import ReviewService
from ppos.application.scratch import ScratchService
from ppos.application.search import KINDS, Found, find_in, kept_places
from ppos.application.secrets_vault import SecretsVaultService
from ppos.application.settings import SettingsService
from ppos.application.skills import SkillService
from ppos.application.snippets import SnippetService
from ppos.application.speech import SpeechService
from ppos.application.task_links import TaskLinkService
from ppos.application.tasks import ProjectService, TaskService
from ppos.application.timebox import TimelineService
from ppos.application.vault import VaultService
from ppos.application.vault_recovery import VaultRecovery
from ppos.application.vault_sync import VaultSyncService
from ppos.application.workflows import WorkflowService
from ppos.domain.documents import ExtractedPage
from ppos.domain.meetings import DayTime, Meeting, MeetingSeries, day_time
from ppos.domain.notes import EntityType
from ppos.infrastructure.age_cipher import AgeCipher
from ppos.infrastructure.backup import LostDatabaseError, lost_database
from ppos.infrastructure.config import Settings, ensure_data_dir
from ppos.infrastructure.db import connect
from ppos.infrastructure.desktop_notify import NotifySend
from ppos.infrastructure.document_store import DocumentStore
from ppos.infrastructure.export_rows import ExportRows
from ppos.infrastructure.extract import (
    EXTRACTOR_VERSION,
    document_title,
    extract_pages,
    sniff,
)
from ppos.infrastructure.ics import parse_ics
from ppos.infrastructure.jobs import ThreadJobRunner
from ppos.infrastructure.leftovers import mark_clean
from ppos.infrastructure.lock_crypto import AesGcmLockCrypto
from ppos.infrastructure.migrations import is_empty_database, prepare_database
from ppos.infrastructure.ocr import ocr_image, ocr_pdf, ocr_tools, ocr_version
from ppos.infrastructure.process_guard import protect_memory
from ppos.infrastructure.space import measure
from ppos.infrastructure.sqlite_repos import SqliteUnitOfWorkFactory
from ppos.infrastructure.unused_record import UnusedRecord
from ppos.infrastructure.vault_attempts import AttemptFile
from ppos.infrastructure.vault_git import SyncNotesFile, VaultGit
from ppos.infrastructure.vault_recovery import SealedBox
from ppos.infrastructure.vault_store import VaultStore
from ppos.infrastructure.vision_ocr import vision_ocr
from ppos.shared.clock import Clock, ZonedClock
from ppos.shared.errors import ValidationError

log = logging.getLogger("ppos")


@dataclass
class Container:
    settings: Settings
    clock: Clock
    uow: SqliteUnitOfWorkFactory
    tasks: TaskService
    projects: ProjectService
    project_page: ProjectPageService
    notes: NoteService
    note_homes: NoteHomeService
    note_properties: NotePropertyService
    note_restructure: NoteRestructureService
    note_content: NoteContentService
    note_lines: NoteLineService
    free_space: FreeSpace
    measure_space: Callable[[], dict[str, int]]
    drawings: DrawingService
    note_tidy: NoteTidyService
    minutes: MinutesService
    links: LinkService
    days: DayService
    capture: CaptureService
    settings_service: SettingsService
    timeline: TimelineService
    meetings: MeetingService
    meeting_notes: MeetingNoteService
    sprints: SprintService
    weeks: WeekService
    book: BookService
    ai: AIRuntime
    documents: DocumentService
    facts: FactService
    career: CareerService
    goals: GoalService
    skills: SkillService
    reviews: ReviewService
    insights: InsightsService
    assistant: AssistantService
    ask: AskService
    ask_steps: AskStepService
    workflows: WorkflowService
    boards: BoardService
    board_outcomes: BoardOutcomeService
    brainstorm: BrainstormService
    diagram_assist: DiagramAssistService
    prompt_run: PromptRunService
    vault: VaultService
    export_all: ExportAllService
    task_links: TaskLinkService
    open_points: OpenPointsService
    note_marks: NoteMarksService
    people: PeopleService
    preparation: PreparationService
    dialogues: DialogueService
    periods: PeriodService
    checklists: ChecklistService
    habits: HabitService
    renewals: RenewalService
    mandalas: MandalaService
    desktop_reminders: DesktopReminders
    locks: LockService
    pictures: LockedPictures
    picture_text: PictureTextService
    speech: SpeechService
    scratch: ScratchService
    snippets: SnippetService
    secrets_vault: SecretsVaultService  # passwords; ``vault`` above is the Markdown export
    vault_sync: VaultSyncService  # its copy in a private Git repository
    vault_recovery: VaultRecovery  # the way back in after a forgotten passphrase

    def find(self, query: str, limit: int = 20, only: str | None = None) -> Found:
        """The search box's answer (Ctrl+K and the notes filter)."""
        found = find_in(self.uow, query, limit, only)
        both = (*found.hits, *found.similar)
        homes = self.note_homes.labels(
            [h.entity_id for h in both if h.entity_type == EntityType.NOTE]
        )
        found.hits = [replace(h, home=homes.get(h.entity_id)) for h in found.hits]
        found.similar = [replace(h, home=homes.get(h.entity_id)) for h in found.similar]
        return found

    def search_words(self) -> SearchWords:
        with self.uow.read() as uow:
            return uow.search.suggestions()

    def search(self, query: str, limit: int = 20) -> list[SearchHit]:
        """Best matches, plus a few of every kind they left out, so none is crowded out."""
        with self.uow.read() as uow:
            hits = uow.search.search(query, limit)
            if len(hits) >= limit:
                hits += kept_places(uow, query, hits, KINDS)
            homes = self.note_homes.labels_in(
                uow, [h.entity_id for h in hits if h.entity_type == EntityType.NOTE]
            )
        return [replace(h, home=homes.get(h.entity_id)) for h in hits]

    def data_replaced(self) -> None:
        """A restore swapped the data folder: forget what was kept in memory about the old data."""
        for service in (self.goals, self.career, self.meetings, self.skills, self.dialogues):
            service.undo_bin.forget()  # an Undo from before would write old rows into the new data
        self.board_outcomes.data_replaced()
        self.ask_steps.forget()
        self.settings_service.reload()
        self.uow.title_words.forget()
        self.locks.reload()
        self.notes.data_replaced()
        self.secrets_vault.reload()  # locks it: the file is another one now


def init_database(settings: Settings) -> list[int]:
    ensure_data_dir(settings)
    lost = lost_database(settings)
    if lost:
        raise LostDatabaseError(lost)
    conn = connect(settings.db_path)
    try:
        new = is_empty_database(conn)
        applied = prepare_database(conn, settings.migrations_dir, settings.auto_migrate)
        if new:
            mark_clean(conn)  # never written without secure_delete
    finally:
        conn.close()
    if applied:
        log.info("applied migrations %s", applied)
    return applied


def build_container(
    settings: Settings, clock: Clock | None = None, jobs: JobRunner | None = None
) -> Container:
    init_database(settings)
    uow = SqliteUnitOfWorkFactory(settings.db_path)
    workspace = SettingsService(uow)
    workspace.get()  # warm the cache so later reads never open a nested transaction
    clock = clock or ZonedClock(workspace.tz)
    tasks = TaskService(uow, clock)
    locks = LockService(uow, clock, AesGcmLockCrypto())
    note_files = DocumentStore(settings.local_data_dir, "note-files")
    board_files = DocumentStore(settings.local_data_dir, "boards")
    pictures = LockedPictures(uow, locks, {"note-files": note_files, "boards": board_files})
    uow.on_pictures = pictures.follow
    notes = NoteService(
        uow,
        clock,
        timedelta(seconds=settings.note_snapshot_interval_seconds),
        locks,
        pictures,
    )
    notes.ensure_link_index()  # once, for notes written before [[links]] were indexed
    notes.ensure_note_points()  # once, after the migration that added them
    meetings = MeetingService(uow, clock, workspace, parse_ics)
    sprints = SprintService(uow, clock, workspace)

    def day_meetings(day: date) -> tuple[DayTime, list[Meeting], dict[str, MeetingSeries]]:
        found, series = meetings.between(day, day)
        return day_time(day, found, series, workspace.get()), found, series

    ai = AIRuntime(
        uow,
        env_config(settings.llm_provider, settings.llm_base_url, settings.llm_model,
                   settings.llm_timeout_seconds, settings.llm_embedding_model),
        settings.llm_allow_remote,
        # legacy .env Ollama setups keep the native API until settings are applied in the app
        env_provider=build_provider(
            settings.llm_provider, settings.llm_base_url, settings.llm_model,
            settings.llm_timeout_seconds, settings.llm_allow_remote,
        ) if settings.llm_provider == "ollama" else None,
    )  # fmt: skip

    def run_template(rel_path: str, values: dict[str, str]) -> tuple[str, str, str, int]:
        """Render a versioned prompt template and run it on the local model."""
        template = load_template(settings.prompts_dir, rel_path)
        system = template.meta.get("role", "You are a careful assistant.")
        temperature, max_tokens = ai.generation_params(
            settings.llm_temperature, settings.llm_max_tokens
        )
        r = ai.generate(
            system, template.render(**values), temperature=temperature, max_tokens=max_tokens
        )
        return r.text, r.model, template.ref, r.latency_ms

    def fits(prompt: str) -> None:
        """Said before the call: the improved text could not come back whole."""
        _, max_tokens = ai.generation_params(settings.llm_temperature, settings.llm_max_tokens)
        room = min(MAX_ANSWER_CHARS, int(max_tokens * 3.5))  # as the context estimate counts
        if ai.name != "none" and len(prompt) > room:
            more = ", or raise Max output tokens in Settings → Local AI"
            raise ValidationError(
                f"this prompt is too long to be improved in one go: {len(prompt):,} characters, "
                f"and the model may write about {room:,}. Improve it in parts"
                f"{more if room < MAX_ANSWER_CHARS else ''}"
            )

    def improver(original: str, style_instruction: str) -> tuple[str, str, str, int]:
        fits(original)
        text, model, ref, latency = run_template(
            "02_writing/improve_prompt/v1.md",
            {"style_instruction": style_instruction, "prompt": original},
        )
        return clean_improved(text), model, ref, latency

    def improver_stream(original: str, style_instruction: str) -> tuple[Iterator[str], str, str]:
        fits(original)
        template = load_template(settings.prompts_dir, "02_writing/improve_prompt/v1.md")
        temperature, max_tokens = ai.generation_params(
            settings.llm_temperature, settings.llm_max_tokens
        )
        chunks = ai.stream(
            template.meta.get("role", "You are a careful assistant."),
            template.render(style_instruction=style_instruction, prompt=original),
            temperature=temperature,
            max_tokens=max_tokens,
        )
        return chunks, ai.detect_model() or ai.model, template.ref

    def stream_template(rel_path: str, values: dict[str, str]) -> tuple[Iterator[str], str, str]:
        template = load_template(settings.prompts_dir, rel_path)
        temperature, max_tokens = ai.generation_params(
            settings.llm_temperature, settings.llm_max_tokens
        )
        chunks = ai.stream(
            template.meta.get("role", "You are a careful assistant."),
            template.render(**values),
            temperature=temperature,
            max_tokens=max_tokens,
        )
        return chunks, ai.detect_model() or ai.model, template.ref

    def local_model_missing() -> str:
        if ai.name == "none":
            return "Local AI is off. Set it up in Settings → Local AI."
        if not is_local(ai.config.base_url):
            return (
                "Prompts only run on a model on this computer, so that your notes stay here. "
                "Point Settings → Local AI at one."
            )
        return ""

    def explainer(original: str, improved: str) -> tuple[list[str], str]:
        text, model, _ref, _ms = run_template(
            "02_writing/explain_changes/v1.md", {"original": original, "improved": improved}
        )
        return parse_change_notes(text, original, improved), model

    def ocr_engine() -> str:
        """Tesseract when installed, else the local model (it must understand images)."""
        if ocr_tools() is not None:
            return ocr_version()
        if ai.name == "none":
            return ""
        return f"vision-{ai.detect_model() or 'local-model'}".replace(" ", "-")

    def read_scan(data: bytes) -> list[ExtractedPage]:
        if ocr_tools() is not None:
            return ocr_pdf(data, settings.local_data_dir / "cache" / "ocr", settings.ocr_lang)
        template = load_template(settings.prompts_dir, "10_documents/ocr_page/v1.md")
        return vision_ocr(
            data,
            lambda system, prompt, images, max_tokens: ai.generate_vision(
                system, prompt, images, max_tokens=max_tokens
            ),
            template.meta.get("role", "You transcribe scanned pages."),
            template.render(),
        )

    def embed_open(texts: list[str]) -> list[list[float]]:
        veil = veil_now(uow)  # locked names do not go along
        return ai.embed([veil.scrub(t) for t in texts])

    meaning = MeaningMatcher(embed_open, lambda: ai.embedding_model)
    job_runner: JobRunner = jobs or ThreadJobRunner()

    documents = DocumentService(
        uow,
        clock,
        DocumentStore(settings.local_data_dir),
        Extractor(
            sniff=sniff,
            pages=extract_pages,
            title=document_title,
            version=EXTRACTOR_VERSION,
            ocr_version=ocr_engine if settings.ocr_enabled else lambda: "",
            ocr=read_scan if settings.ocr_enabled else None,
        ),
        job_runner,
    )
    documents.resume_pending()
    meetings.top_up_series()  # open-ended series you created stay filled ahead
    scratch = ScratchService(uow, clock)
    scratch.archive_stale()  # pads untouched for 30 days move to the archive

    boards = BoardService(uow, clock, tasks, board_files, locks, pictures)
    boards.on_retitle = notes.follow_board_rename

    goals = GoalService(uow, clock, tasks)
    renewals = RenewalService(uow, clock)
    days = DayService(
        uow, clock, settings.default_capacity_minutes, day_meetings,
        unestimated_minutes=lambda: workspace.get().default_task_minutes,
        workdays=lambda: workspace.get().workdays,
    )  # fmt: skip
    assistant = AssistantService(uow, clock, ai, run_template, job_runner, days, workspace.tz)
    boards.on_change = assistant.board_changed
    weeks = WeekService(uow, clock, workspace, meetings, sprints)
    career = CareerService(uow, clock, tasks, meaning)
    periods = PeriodService(uow, clock, workspace.tz)
    reviews = ReviewService(
        uow, clock, meetings, goals, run_template, enabled=lambda: ai.name != "none"
    )
    if ai.embedding_model:
        assistant.start_index()  # keep search by meaning fresh in the background

    def note_vault(word: str) -> None:
        """Only that something happened: no name, id or count. The vault file is written already,
        so a busy database must not turn that into an error."""
        try:
            with uow() as work:
                work.audit.record("secrets_vault", "", word)
                work.commit()
        except Exception:
            log.warning("the audit log missed a vault entry")

    vault_store = VaultStore(settings.local_data_dir)
    secrets_vault = SecretsVaultService(
        vault_store,
        AgeCipher(settings.local_data_dir / "config" / "vault_cost"),
        clock,
        protect=protect_memory,
        note=note_vault,
        attempts=AttemptFile(settings.local_data_dir / "config" / "vault_attempts"),
    )
    open_points = OpenPointsService(uow, notes, tasks)
    note_marks = NoteMarksService(uow, notes)
    ask = AskService(
        uow, clock, ai, run_template, workspace, assistant, weeks, meetings, open_points,
        note_marks, workspace.tz,
    )  # fmt: skip
    meeting_notes = MeetingNoteService(uow, clock, workspace.tz, notes, open_points)
    note_properties = NotePropertyService(uow, clock, locks)
    vault = VaultService(notes, uow, clock, note_properties)
    picture_reading = PictureTextService(
        uow,
        workspace,
        pictures,
        lambda data: ocr_image(data, settings.ocr_lang, lambda: picture_reading.should_stop()),
        lambda: settings.ocr_enabled and shutil.which("tesseract") is not None,
        clock,
    )
    return Container(
        settings=settings,
        clock=clock,
        uow=uow,
        tasks=tasks,
        projects=ProjectService(uow, clock),
        project_page=ProjectPageService(uow, clock, workspace.tz),
        notes=notes,
        note_homes=NoteHomeService(uow, clock, workspace.tz),
        note_properties=note_properties,
        note_restructure=NoteRestructureService(uow, clock),
        note_content=NoteContentService(uow, clock, notes),
        note_lines=NoteLineService(uow, notes, clock, workspace.tz),
        drawings=DrawingService(uow, clock, locks),
        free_space=FreeSpace(uow, locks, pictures, UnusedRecord(settings.local_data_dir)),
        measure_space=lambda: measure(settings),
        minutes=MinutesService(
            uow,
            workspace.tz,
            notes,
            lambda: ai.name != "none",
            lambda values: run_template("02_writing/minutes_summary/v1.md", values)[0],
        ),
        note_tidy=NoteTidyService(
            uow,
            lambda: ai.name != "none",
            lambda values: run_template("02_writing/tidy_note/v1.md", values)[0],
        ),
        links=LinkService(uow, clock),
        days=days,
        capture=CaptureService(uow, clock, tasks, notes, meetings, workspace.tz, workspace.get),
        settings_service=workspace,
        timeline=TimelineService(
            clock, tasks, days, lambda d: meetings.between(d, d), workspace.get
        ),
        meetings=meetings,
        sprints=sprints,
        weeks=weeks,
        book=BookService(
            uow,
            clock,
            improver,
            improver_stream=improver_stream,
            explainer=explainer,
            cleaner=clean_improved,
        ),
        ai=ai,
        documents=documents,
        facts=FactService(uow, clock, run_template, job_runner, enabled=lambda: ai.name != "none"),
        career=career,
        goals=goals,
        skills=SkillService(uow, clock, goals, meaning),
        insights=InsightsService(uow, clock, meetings),
        assistant=assistant,
        ask=ask,
        ask_steps=AskStepService(uow, clock, tasks, notes, open_points, ask.require),
        reviews=reviews,
        boards=boards,
        board_outcomes=BoardOutcomeService(uow, clock, boards, tasks, notes),
        brainstorm=BrainstormService(uow, clock, boards, run_template, lambda: ai.name != "none"),
        prompt_run=PromptRunService(uow, stream_template, local_model_missing, locks.is_unlocked),
        diagram_assist=DiagramAssistService(uow, run_template, lambda: ai.name != "none"),
        locks=locks,
        pictures=pictures,
        picture_text=picture_reading,
        speech=SpeechService(settings, workspace, locks, notes, boards),
        secrets_vault=secrets_vault,
        vault_sync=VaultSyncService(
            secrets_vault,
            vault_store,
            VaultGit(settings.local_data_dir),
            SyncNotesFile(settings.local_data_dir),
            clock,
        ),
        vault_recovery=VaultRecovery(secrets_vault, SealedBox()),
        scratch=scratch,
        snippets=SnippetService(uow),
        vault=vault,
        export_all=ExportAllService(
            vault,
            boards,
            documents,
            ExportRows(settings.db_path, settings.local_data_dir),
            clock,
            workspace.tz,
            note_properties,
        ),
        task_links=TaskLinkService(uow),
        open_points=open_points,
        note_marks=note_marks,
        meeting_notes=meeting_notes,
        people=PeopleService(uow, clock, workspace.tz),
        dialogues=DialogueService(uow, clock, workspace.tz, notes, locks, periods.words),
        periods=periods,
        preparation=PreparationService(uow, clock, workspace.tz, notes, meeting_notes),
        checklists=ChecklistService(uow, clock, tasks),
        habits=HabitService(uow, clock),
        renewals=renewals,
        mandalas=MandalaService(uow, clock, tasks),
        desktop_reminders=DesktopReminders(
            days,
            renewals,
            workspace.get,
            clock,
            settings.local_data_dir / "cache" / "reminders.json",
            NotifySend(settings.web_dist_dir / "icon-192.png"),
        ),
        workflows=WorkflowService(
            uow,
            clock,
            tasks,
            weeks,
            reviews,
            career,
            notes,
            lambda: workspace.get().default_task_minutes,
            workspace.get,
        ),
    )
