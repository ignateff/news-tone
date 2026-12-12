module.exports = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "scope-enum": [2, "always", ["KB-006", "KB-007", "KB-008"]],
    "scope-empty": [2, "never"],
  },
};
