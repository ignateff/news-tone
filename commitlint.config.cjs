module.exports = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "scope-enum": [2, "always", ["KB-006"]],
    "scope-empty": [2, "never"],
  },
};
