/**
 * Worktable's tools that only read, as its released catalog marks them
 * (`mcp-tools.preview.json`; a test keeps the two the same). The router
 * trusts this list, never a Worktable's own word about its tools.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "fetch",
  "search",
  "worktable_annotations_read",
  "worktable_docs_read",
  "worktable_drawings_read",
  "worktable_files_read",
  "worktable_files_render",
  "worktable_guidance",
  "worktable_html_read",
  "worktable_mermaid",
  "worktable_records_query",
  "worktable_search",
  "worktable_skills_read",
  "worktable_state",
  "worktable_threads_read",
  "worktable_thread_file_read",
])
