"use client";

import {
  ActionIcon,
  Box,
  Container,
  Group,
  Modal,
  Stack,
  Text,
  Title,
  UnstyledButton,
  useMantineColorScheme,
} from "@mantine/core";
import { useDisclosure, useMounted } from "@mantine/hooks";
import { levels } from "@news-tone/shared";
import { IconBook, IconMoon, IconSun, IconX } from "@tabler/icons-react";
import classes from "./AppHeader.module.css";

/** Theme colour keys of the four yellow levels, in rubric order. */
const LEVEL_COLORS = ["level-none", "level-low", "level-medium", "level-high"] as const;

/**
 * Application header: brand mark, the guide dialog and the colour-scheme
 * toggle. The scheme toggle keeps a stable accessible name ("Тёмная тема") and
 * reports its state through `aria-pressed`, which is how the prototype does it
 * and what the toggle-button pattern expects.
 */
export function AppHeader() {
  const [helpOpened, { open: openHelp, close: closeHelp }] = useDisclosure(false);
  const { colorScheme, toggleColorScheme } = useMantineColorScheme();
  const mounted = useMounted();
  // Display state lags the real scheme until mount: the server cannot know
  // the stored scheme, so its toggle is always the light one, and the first
  // client render must say the same thing or hydration mismatches. Once
  // mounted, the toggle mirrors the stored scheme. The click still toggles
  // the factual Mantine state, never this display value.
  const dark = mounted && colorScheme === "dark";

  return (
    <>
      <header className={classes.header}>
        <Container>
          <div className={classes.bar}>
            <div className={classes.brand}>
              <svg className={classes.mark} viewBox="0 0 36 36" aria-hidden="true">
                <rect width="36" height="36" rx="10" fill="var(--mantine-primary-color-filled)" />
                <g stroke="var(--mantine-color-white)" strokeWidth="3.7" strokeLinecap="round">
                  <path d="M8 17v9m6.6-16v12m6.7-8v12M28 10v9" />
                </g>
              </svg>
              NewsTone
            </div>
            <div className={classes.tools}>
              <UnstyledButton
                className={classes.help}
                onClick={openHelp}
                aria-label="Как это работает"
              >
                <IconBook size={20} stroke={1.8} aria-hidden="true" />
                <span className={classes.helpLabel}>Как это работает</span>
              </UnstyledButton>
              <div className={classes.divider} aria-hidden="true" />
              <ActionIcon onClick={toggleColorScheme} aria-label="Тёмная тема" aria-pressed={dark}>
                {dark ? (
                  <IconSun size={20} stroke={1.8} aria-hidden="true" />
                ) : (
                  <IconMoon size={20} stroke={1.8} aria-hidden="true" />
                )}
              </ActionIcon>
            </div>
          </div>
        </Container>
      </header>

      <Modal opened={helpOpened} onClose={closeHelp} withCloseButton={false} size={560}>
        <Group justify="space-between" align="flex-start" wrap="nowrap" mb="md">
          <Title order={2}>Как это работает</Title>
          <ActionIcon onClick={closeHelp} aria-label="Закрыть">
            <IconX size={20} stroke={1.8} aria-hidden="true" />
          </ActionIcon>
        </Group>
        <Stack gap="md">
          <Text>
            NewsTone оценивает, как автор подаёт новость. Достоверность фактов нужно проверять
            отдельно.
          </Text>
          <Stack gap="xs">
            <Title order={3}>Уровень желтизны</Title>
            <Text>
              Чем сильнее приёмы влияют на вывод читателя, тем выше оценка. Маркер показывает балл
              Jev от 0 до 100. Проценты под шкалой отражают вероятность каждого уровня по оценке
              Jev. Резервная модель определяет только уровень.
            </Text>
          </Stack>
          <Stack gap="sm">
            {levels.map((level, index) => (
              <div key={level.label}>
                <Group gap="xs">
                  <Box
                    w={10}
                    h={10}
                    bg={`${LEVEL_COLORS[index]}.6`}
                    className={classes.dot}
                    aria-hidden="true"
                  />
                  <Text fw={600}>{level.label}</Text>
                </Group>
                <Text size="sm" c="dimmed">
                  {level.criterion}
                </Text>
              </div>
            ))}
          </Stack>
          <Stack gap="xs">
            <Title order={3}>Приёмы подачи</Title>
            <Text>
              У каждого приёма есть дословная цитата и пояснение. Одна фраза может содержать
              несколько приёмов.
            </Text>
          </Stack>
        </Stack>
      </Modal>
    </>
  );
}
