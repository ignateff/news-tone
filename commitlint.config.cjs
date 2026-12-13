module.exports = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "scope-enum": [
      2,
      "always",
      [
        "KB-006",
        "KB-007",
        "KB-008",
        "KB-009",
        "KB-010",
        "KB-011",
        "KB-014",
        "KB-015",
        "KB-016",
        "KB-017",
        "KB-018",
        "KB-019",
        "KB-020",
        "KB-021",
      ],
    ],
    "scope-empty": [2, "never"],
  },
};
