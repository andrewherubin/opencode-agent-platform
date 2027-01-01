---
name: platform-tools
description: Exact input schemas for Quarterdeck platform tools (platform_delegate, platform_wait, platform_finish, platform_task_status) and common validation pitfalls.
---

# Platform Tools

Load before calling any `platform_*` tool. Inputs are validated strictly; a wrong shape fails with `Schema validation failed`.

## Rules
- Pass one JSON object matching the tool's input schema.
- Omit optional fields you do not need. Do not send `null` for optional string, number, or array fields.
- Use arrays only where `[]` is shown; use strings where a string is shown.
- Task IDs are opaque strings returned by `platform_delegate` (or the daemon); never invent them.
- Fix the input on validation errors instead of retrying the same malformed call.

## Schemas

### platform_delegate
```json
{
  "tasks": [
    {
      "goal": "required non-empty string",
      "title": "optional string",
      "agent": "optional string (defaults to coder)",
      "scope": {},
      "acceptance": {},
      "dependsOn": ["task-id"],
      "budget": {}
    }
  ]
}
```
- `tasks` is required and must be an array, even for one task.
- Each task requires `goal`.

### platform_wait
```json
{
  "taskIDs": ["task-id"],
  "timeoutMs": 300000
}
```
- `taskIDs` is a required array of strings; `timeoutMs` is an optional number.

### platform_finish
```json
{
  "taskID": "task-id",
  "status": "completed",
  "summary": "optional string"
}
```
- `status` must be exactly `"completed"`, `"failed"`, or `"cancelled"`.
- `taskID` is optional when the current session is linked to a platform task; include it when known.

### platform_task_status
```json
{
  "taskID": "task-id"
}
```
- `taskID` is a required string.

## Common mistakes
- Missing required `goal` in a task spec.
- Passing `tasks` as one object instead of an array.
- Sending `null` for optional fields (for example `title: null`, `agent: null`, `taskIDs: null`).
- Using status values like `"done"` or `"success"` instead of the exact literals.
