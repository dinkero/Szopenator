/**
 * App shell. Screen routing gets fleshed out once the Scale Runner and Home
 * screens land (plan tasks 15–16); for now this proves the scaffold boots.
 */
export function App(): React.JSX.Element {
  return (
    <>
      <div className="bg-grid" />
      <main style={{ position: 'relative', zIndex: 1, padding: 'var(--sp-7)' }}>
        <h1 style={{ fontSize: 42, color: 'var(--neon-cyan)' }}>SZOPENATOR</h1>
        <p style={{ color: 'var(--text-dim)' }}>Scaffold online. Core modules next.</p>
      </main>
    </>
  );
}
