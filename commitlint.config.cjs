const scopePattern = /^KB-\d{3}$/;

// Any syntactically valid Fusion task id (KB- plus exactly three digits) is
// an accepted scope; a new task never needs a config edit first. Existence
// of the task is deliberately not checked (no board/network access here),
// and an empty scope stays the sole diagnostic of "scope-empty".
const fusionTaskScopeRule = (parsed) => {
  const scope = parsed.scope;
  if (!scope) {
    return [true];
  }
  return scopePattern.test(scope)
    ? [true]
    : [false, "scope must match KB- followed by exactly three digits (for example, KB-024)"];
};

module.exports = {
  extends: ["@commitlint/config-conventional"],
  plugins: [
    {
      rules: {
        "scope-fusion-task": fusionTaskScopeRule,
      },
    },
  ],
  rules: {
    "scope-fusion-task": [2, "always"],
    "scope-empty": [2, "never"],
  },
};
