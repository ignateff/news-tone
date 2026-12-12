import { Container } from "@mantine/core";
import { AnalyzeForm } from "./_components/AnalyzeForm";

export default function Home() {
  return (
    <Container>
      <main>
        <h1>Оценка подачи новости</h1>
        <p className="lead">
          Вставьте заголовок и/или текст новости. Разбор покажет приёмы подачи с дословными цитатами
          и, когда есть основания, общий уровень желтизны. Текст никуда не сохраняется.
        </p>
        <AnalyzeForm />
      </main>
    </Container>
  );
}
