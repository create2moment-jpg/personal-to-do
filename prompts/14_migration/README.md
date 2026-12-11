# Moving your data from another tool into Personal OS

Personal OS reads one file format, `ppos-import` (`schemas/import.v1.json`; `ppos import --example`
prints a small example). You never type that format by hand: something converts your old data into
it, and `ppos import` checks it and brings it in safely.

There are two ways to do the converting. Pick the first one if you can.

| | Path | When |
|---|---|---|
| **A (primary)** | A coding agent (GitHub Copilot agent mode in VS Code, or any agent that can read files and run commands) opens the old tool's project, finds its data and writes a small converter script. | The old tool is something you built or can open on your computer: a database, JSON/CSV/Markdown files. Exact, repeatable, no copying and pasting. |
| **B (fallback)** | You export from the old tool, cut the export into chunks and have your local LLM reformat each chunk. | A tool with no structured data you can reach (a web app that only exports a file, notes you pasted, meeting minutes in a document). |

Everything stays on your computer: the agent reads local files, the model is local, and the files
you produce are never added to the repository (keep them in `~/ppos-import/`).

## Path A - a coding agent writes the converter

1. Open the **old tool's repository** in VS Code and switch Copilot Chat to **Agent** mode.
2. Open `prompts/14_migration/agent/v1.md` from this repository, replace `<personal-os>` with the
   folder where Personal OS is installed, and paste the whole prompt into the chat.
3. The agent first describes what it found (where the data is, which fields exist) - read that and
   correct it if something is wrong. Then it writes `convert.py` and the JSON files into
   `~/ppos-import/`, runs `ppos import` as a dry run against a throwaway data folder, and fixes its
   own converter until there are no problems.
4. It stops with a summary: counts, what matched and what will be created, what ended up in notes.
5. You apply it, first into a throwaway folder, then for real:

```bash
ppos --data-dir ~/ppos-import-test migrate up
ppos --data-dir ~/ppos-import-test import ~/ppos-import/import-*.json --apply
ppos --data-dir ~/ppos-import-test serve        # look around, then stop it (Ctrl+C)

ppos import ~/ppos-import/import-*.json         # dry run on your real data
ppos import ~/ppos-import/import-*.json --apply # a backup is written first
```

The agent never runs `--apply` and never writes to either app's data. Delete the test folder when
you are done (`rm -rf ~/ppos-import-test`).

## Path B - chunks and your local LLM

### 1. Export from the old tool

| Tool | How to export | Which prompt |
|---|---|---|
| **Todoist** | A project's menu (three dots) -> *Download as CSV* (one file per project; the file name is the project). Or *Settings -> Backups*. | `tasks` |
| **Trello** | Board menu -> *Print, export and share* -> *Export as JSON*. | `tasks` |
| **Notion** | A database -> *...* -> *Export* -> *Markdown & CSV*. Table of tasks: use the CSV. Pages of text: see "When you do not need an LLM". | `tasks` (CSV), `notes` (text) |
| **Jira** | Filter / board -> *Export* -> *CSV (all fields)* (or *current fields*). | `tasks` |
| **Microsoft To Do** | There is no export button. Use the Microsoft 365 data export, or select the list in the web app and copy it as text. | `tasks` |
| **Microsoft Planner** | Plan -> *...* -> *Export plan to Excel*, then save the sheet as CSV. | `tasks` |
| **Excel / Google Sheets** | *File -> Save as -> CSV (UTF-8)*. Keep the header row in every chunk. | `tasks` |
| **Markdown checklists** | Nothing to export: use the `.md` file as it is. | `tasks` |
| **OneNote** | A page or section -> *File -> Export* as Word or PDF, or copy the text. Open it and copy the text. | `notes` |
| **Evernote** | Select notes -> *File -> Export notes* (ENEX), or copy the text of each note. | `notes` |
| **Google Keep** | Google Takeout -> Keep (HTML or JSON); copy the text. | `notes` |
| **Meeting logs / minutes** | A document or table with dates, titles, people and notes. | `meetings` |

### 2. Cut it into chunks

Small models lose track in long inputs. Make chunks of **30 to 50 items** (rows of a CSV, cards,
checklist lines, notes). Keep the header row of a CSV with every chunk. Note the number of the first
item of each chunk: you give it to the prompt as `first_row`, so items without an id get the same
number whatever the chunking (that is what keeps a re-import from duplicating anything).
Keep projects whole where you can, but it does not matter if a project appears in several chunks:
the same project is recognised by its ref.

### 3. Run a prompt on each chunk

Pick the prompt: `tasks/v1.md` (use `tasks/v1.small.md` for 7-8B models), `notes/v1.md` or
`meetings/v1.md`. It has placeholders: `{{source}}` (the tool, e.g. `todoist`), `{{today}}`,
`{{weekday}}`, `{{first_row}}`, `{{chunk}}` and, for meetings, `{{tz_offset}}` (e.g. `+01:00`).

**In a chat window** (LM Studio, Open WebUI, Ollama...): copy the prompt, replace the placeholders
by hand, paste the chunk where `{{chunk}}` stands, and send. Copy the answer (only the JSON) into a
file `import-01.json`. Use a fresh chat for each chunk.

**With a script** against an OpenAI-compatible local endpoint (for example llama.cpp or LM Studio at
`http://127.0.0.1:8080/v1/chat/completions`; Ollama has `http://127.0.0.1:11434/v1/...`):

```bash
# 1) fill the placeholders and build the request (temperature 0 = the same answer every time)
python3 - <<'PY' > body.json
import json, pathlib
prompt = pathlib.Path("prompts/14_migration/tasks/v1.md").read_text(encoding="utf-8").split("---\n", 2)[2]
values = {"source": "todoist", "today": "2026-12-11", "weekday": "Friday", "first_row": "1",
          "tz_offset": "+01:00", "chunk": pathlib.Path("chunk-01.txt").read_text(encoding="utf-8")}
for key, value in values.items():
    prompt = prompt.replace("{{" + key + "}}", value)
print(json.dumps({"model": "local", "temperature": 0, "messages": [{"role": "user", "content": prompt}]}))
PY

# 2) ask the model and keep only the answer
curl -s http://127.0.0.1:8080/v1/chat/completions -H "Content-Type: application/json" \
     -d @body.json | python3 -c "import json,sys; print(json.load(sys.stdin)['choices'][0]['message']['content'])" > import-01.json
```

Repeat for `chunk-02.txt` -> `import-02.json`, and so on. Keep these files out of the repository
(a folder such as `~/ppos-import/`). If a model wraps the answer in a code fence, delete the fence
line; `ppos import` tells you when a file is not valid JSON.

### 4. Check, fix, apply

```bash
ppos import import-*.json           # dry run: changes nothing, lists every problem
```

The report counts what it found, says which projects and people **match** ones you already have
(same name, upper or lower case) and which will be **created**, and lists problems with their place,
for example `import-02.json: tasks[7].project: no project with ref or name "Q1"`. For each problem
either run the prompt again on that chunk, or open the file and fix the line by hand. Repeat until
it says "No problems found". Then:

```bash
ppos migrate up                      # only if it tells you the database needs it
ppos import import-*.json --apply    # writes a backup first, then imports
```

Open the app and check Tasks, Projects, People, Notes and Meetings. Running the same command again
changes nothing: what is already imported is skipped (the list of what was imported is
`<data folder>/import/ledger.json`). Existing items are never changed or deleted.

## When you do not need an LLM at all

- **Obsidian vaults and Notion / Markdown pages**: *Notes -> Import* takes Markdown files straight in.
- **Calendars (Outlook, Google, Apple)**: *Meetings -> Import calendar* reads `.ics` files.
- **Already structured data** (a database of your own): use Path A.

## What is in this folder

```
agent/v1.md            the prompt for a coding agent (Path A)
tasks/v1.md            tasks, projects, people from a task-list export (v1.small.md for small models)
notes/v1.md            notes (OneNote, Evernote, Keep, plain text) kept word for word
meetings/v1.md         meeting logs and minutes -> meetings and people
*/output.schema.json   points at schemas/import.v1.json
*/fixtures/            synthetic cases: <name>.input.txt (the first line, #context:, gives the
                       placeholder values) and <name>.expected.json (what a good answer looks like)
```

The expected files are checked against the schema and imported into a scratch data folder by the
test suite (`tests/integration/test_import.py`). All fixtures are made up.
