import type { SessionData, SessionModel, SessionUsage } from "cody-core";

function verify(data: SessionData) {
  data.model satisfies SessionModel | undefined;
  data.context_window.current_usage satisfies SessionUsage | null;
  data.session_name satisfies string | undefined;
  // @ts-expect-error Session metadata is readonly.
  data.cwd = "/changed";
  // @ts-expect-error Nested session data is readonly too.
  data.workspace.project_dir = "/changed";
  // @ts-expect-error Unknown context usage cannot be treated as a guaranteed number.
  data.context_window.used_percentage satisfies number;
  if (data.model) {
    // @ts-expect-error Model data is readonly.
    data.model.id = "changed";
  }
}
void verify;
