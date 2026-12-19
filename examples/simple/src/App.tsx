import { Fragment } from 'react';
import useSWR, { mutate } from 'swr';

function useWhoami() {
  const { data: whoami } = useSWR<string>('/whoami/');
  return (
    whoami
      ?.split('\n')
      .filter((line) => line.trim().length !== 0)
      .map((line): [string, string] => {
        const [name, value] = line.split(':', 2);
        if (value === undefined) return ['Request', name];
        return [name, value.trim()];
      }) ?? []
  );
}

const IdentityPre: React.FC<{
  rows: [name: string, value: string][];
}> = ({ rows }) => {
  return (
    <pre
      data-test-id='csr-identity'
      style={{
        textWrap: 'pretty',
        overflowWrap: 'anywhere',
        display: 'grid',
        gridTemplateColumns: 'auto 1fr',
        columnGap: '1rem',
        margin: '1rem auto 0',
        maxWidth: 'min(72rem, 80vw)',
        textAlign: 'left',
      }}
    >
      {rows.map(([name, value], i) => (
        <Fragment key={i}>
          <div style={{ fontWeight: 'bold', textAlign: 'right' }}>{name}:</div>
          <div>{value}</div>
        </Fragment>
      ))}
    </pre>
  );
};

export function App() {
  const rows = useWhoami();
  const { data: session } = useSWR('/session/userinfo');
  const { data: exchange } = useSWR('/exchange/userinfo');

  function signOut() {
    window.location.assign('/session/logout');
  }

  return (
    <main
      style={{ margin: '0 auto', maxWidth: 'min(760px, calc(100% - 2rem))' }}
    >
      <div style={{ textAlign: 'center' }}>
        <h1>Hello from Visage</h1>
        <button onClick={signOut}>Sign out</button>
      </div>

      <h2>/whoami/</h2>
      <button
        aria-label='Revalidate /whoami/'
        onClick={() => void mutate('/whoami/')}
      >
        Revalidate
      </button>
      <IdentityPre rows={rows} />

      <h2>/session/userinfo</h2>
      <button
        aria-label='Revalidate /session/userinfo'
        onClick={() => void mutate('/session/userinfo')}
      >
        Revalidate
      </button>
      <pre>{JSON.stringify(session, null, 2)}</pre>

      <h2>/exchange/userinfo</h2>
      <button
        aria-label='Revalidate /exchange/userinfo'
        onClick={() => void mutate('/exchange/userinfo')}
      >
        Revalidate
      </button>
      <pre>{JSON.stringify(exchange, null, 2)}</pre>
    </main>
  );
}
