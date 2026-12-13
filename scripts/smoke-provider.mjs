/** Ручная платная проверка только Jev. Запуск после `pnpm build`, не в CI. */
const apiKey = process.env.OPENCODE_API_KEY || process.env.JEV_OPENCODE_API_KEY;
if (!apiKey) {
  process.stderr.write(
    "Задайте OPENCODE_API_KEY (или JEV_OPENCODE_API_KEY) и выполните pnpm smoke:provider после pnpm build. Запрос не отправлен.\n",
  );
  process.exitCode = 2;
} else {
  await checkJev(apiKey);
}

async function checkJev(providerKey) {
  let createOpenCodeGoModels;
  let rubric;
  try {
    ({ createOpenCodeGoModels } = await import("../apps/api/dist/models/index.js"));
    ({ rubric } = await import("../packages/shared/dist/index.js"));
  } catch {
    process.stderr.write("Не удалось загрузить адаптеры. Выполните pnpm build перед проверкой.\n");
    process.exitCode = 1;
    return;
  }

  try {
    const models = createOpenCodeGoModels({ apiKey: providerKey, rubric });
    const result = await models.classify({
      title: "ШОК: цены рухнули",
      body: "Цены снизились на один процент, сообщили статистики.",
    });
    process.stdout.write(`Jev ответил корректно. Уровень: ${result.level}.\n`);
  } catch (error) {
    const diagnostic =
      error?.message === "provider region error"
        ? "Jev недоступен: возможен 403 RegionError."
        : "Jev не вернул корректный ответ. Проверьте ключ, доступность провайдера и квоты.";
    process.stderr.write(`${diagnostic}\n`);
    process.exitCode = 1;
  }
}
