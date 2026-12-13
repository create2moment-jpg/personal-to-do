"""SQL fragments about the task tree that more than one repository needs."""

# A task that is not a step of another task: loose, or filed under an initiative, epic or story.
NOT_A_SUBTASK = "(parent_id IS NULL OR parent_id IN (SELECT id FROM tasks WHERE kind <> 'task'))"
