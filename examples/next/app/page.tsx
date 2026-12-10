export default function Home() {
  return (
    <main>
      <h1>Graytower + Next.js</h1>
      <form action="/api/upgrade" method="post">
        <button type="submit">Upgrade</button>
      </form>
    </main>
  );
}
