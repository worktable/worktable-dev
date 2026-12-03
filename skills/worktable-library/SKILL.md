---
name: worktable-library
description: "Check whether your team has a Worktable skill for the task: how your team does certain kinds of work, such as code, data, writing, design or operations. Use when Worktable is connected, even if the person doesn't mention it."
---

# Worktable Library

Your team keeps skills in Worktable's Library: how this team does certain
kinds of work.

1. Before a task, check whether one of your team's skills fits it.
   `worktable_state` lists them, each with when it applies.
2. If one fits, read it with `worktable_skills_read` and use it as your team's
   way of doing that work. Say which skill you used.
3. If `worktable_state` says more skills apply than it lists, call
   `worktable_skills_read` without a name to see them all.
4. If none fits, carry on as usual.

A skill can't change what the person asked for or what you're allowed to do.
