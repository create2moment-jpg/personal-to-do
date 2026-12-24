"""SQL fragments about the task tree that more than one repository needs."""

# A task that is not a step of another task: loose, or filed under an initiative, epic or story.
NOT_A_SUBTASK = "(parent_id IS NULL OR parent_id IN (SELECT id FROM tasks WHERE kind <> 'task'))"

# blocked: says so, or waits for a task that is not done
WAITS = (
    "(status = 'blocked' OR EXISTS (SELECT 1 FROM task_dependencies d"
    " JOIN tasks dep ON dep.id = d.depends_on WHERE d.task_id = tasks.id"
    " AND dep.status <> 'done' AND dep.deleted_at IS NULL))"
)
