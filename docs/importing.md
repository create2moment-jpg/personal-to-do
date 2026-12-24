# Moving from another tool

You can bring your tasks, projects, people, notes and meetings from another tool into Personal OS.
Nothing leaves your computer, nothing you already have is changed, and a backup is written before
anything is added.

## How it works

Every old tool stores things differently, so there is one common file format (`ppos-import`, a
JSON file; see `schemas/import.v1.json`, or run `ppos import --example`). Something converts your
old data into that format, and `ppos import` then checks the files and brings them in:

1. **Convert** - with a coding agent (best), or with your local AI model, chunk by chunk.
2. **Check** - `ppos import import-*.json` is a dry run. It changes nothing and lists every problem
   with its place.
3. **Apply** - `ppos import import-*.json --apply`.

Step-by-step instructions, the prompts and an export cheat sheet for each tool are in
[prompts/14_migration/README.md](../prompts/14_migration/README.md).

## Which way to convert

- **The old tool is yours (a database, JSON, CSV or Markdown files you can reach):** open its
  project in VS Code, switch GitHub Copilot to Agent mode and paste
  `prompts/14_migration/agent/v1.md`. The agent finds the data, writes a small read-only converter
  and checks it with a dry run until there are no problems. It never applies anything: you do.
- **Anything else (Todoist, Trello, Jira, Notion, Microsoft To Do / Planner, spreadsheets,
  checklists, OneNote / Evernote, meeting logs):** export from the tool, cut the export into
  chunks of 30-50 items and run the prompt for that kind of data with your local model. The README
  shows a copy-paste `curl` example and how to do it in a chat window.
- **No AI needed:** Markdown notes (Obsidian, Notion pages) go in through *Notes -> Import*
  (the folders `Projects/<name>`, `Areas/<area>/<folder>`, `Library` or `Resources`, and `Archive`
  become the notes' homes; every other folder goes to the Inbox), and calendars through *Meetings -> Import calendar* (`.ics`).

## What the format can hold

| Section | Fields |
|---|---|
| `projects` | `ref`, `name`, `emoji`, `area` (a free-text label such as "Work"), `notes` (the project description), `kind` (ongoing or outcome, the default), `next_step` (one line) |
| `people` | `ref`, `name`, `role`, `talking_points` |
| `tasks` | `ref`, `title`, `project`, `status` (backlog, planned, in_progress, blocked, done), `scheduled_date` (the day to do it), `due_date` (the deadline), `start_time`, `kind` (initiative, epic, story or task; default task), `priority` (1 highest to 4), `estimate_minutes`, `tags`, `notes`, `repeat` ("every mon", "every weekday", "every 2 weeks", "every month"), `subtasks`, `depends_on`, `completed_on` |
| `notes` | `ref`, `title`, `body` (Markdown), `kind` (general, journal, meeting, technical, project, idea, learning, career_evidence, template), `tags`, `note_date`, `project` |
| `meetings` | `ref`, `title`, `start` (with a UTC offset), `minutes`, `kind` (meeting or call), `attendees`, `notes`, `project` |

`kind` places an item in the Roadmap (`initiative`, `epic`, `story` or `task`; leave it out for a plain task). A task's `subtasks`
become plain tasks under it, so an epic or story with `subtasks` arrives with its tasks. Nesting items of different levels
inside each other (a `parent` field) is not part of the format yet: file them in the Roadmap after the import.

`ref` is the item's id in the old tool (any text). It is what lets items point at each other
(`project`, `depends_on`, `attendees`) and what lets a second run skip what is already there.
`source` names the old tool; refs are only unique within one source. A project or person can also be
referred to by exact name. Anything the format has no field for (comments, links, assignee, labels
you do not want as tags, original status) belongs in the item's `notes`.

## The check (dry run)

```bash
ppos import import-*.json
```

It prints counts per section, which projects and people are **matched** to ones you already have
(same name, upper or lower case) and which will be **created**, what would be **skipped** because it
was imported before, warnings, and problems like these:

```
import-01.json: tasks[3].due_date: "31/12" is not a YYYY-MM-DD date
import-02.json: tasks[7].project: no project with ref or name "Q1"
import-01.json: tasks[2].status: planned without scheduled_date (use "backlog", and due_date for a deadline)
tasks.depends_on: dependency cycle: a -> b -> a
```

With any problem the exit code is not zero and `--apply` refuses. Give all files of one conversion
together: they are checked as one batch, so a task in `import-02.json` can use a project defined in
`import-01.json`.

## Applying

```bash
ppos import import-*.json --apply
```

- It refuses when there are problems, or when the database needs `ppos migrate up`.
- It writes a verified backup first (the same one `ppos migrate` writes), then creates projects,
  people, tasks, subtasks, dependencies, notes and meetings through the same code the app uses, so
  the change log and search are up to date.
- It never changes or deletes what you already have. A project or person with the same name as an
  existing one is **matched**, not copied: its notes, role and so on are left alone.
- Running it again (or with an overlapping file) skips what was imported already. The record of
  that is `<data folder>/import/ledger.json` (readable only by you). If you restore an older backup
  and want to import again, delete that file. If an import stopped half way, run the same command
  again.
- Use `--data-dir` to import into another data folder. Try it first in a throwaway folder
  (`--data-dir ~/ppos-import-test`) and look at the result with `ppos --data-dir ... serve`.

## Good to know

- Finished tasks without `completed_on` count as finished on the day you import.
- A task with `scheduled_date` becomes planned for that day; with only `due_date` it stays in the
  backlog.
- A repeating task without a `scheduled_date` stays in the backlog until you plan it.
- People named as meeting attendees, or in a task's `with`, are created if you do not have them yet.
- Keep the files with your exported data out of the repository (use `~/ppos-import/`): they hold
  private data.
