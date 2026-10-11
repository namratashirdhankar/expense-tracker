import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import SyncEmailButton from './SyncEmailButton';
import MonthlySpendingLimit from './MonthlySpendingLimit';
import ApproveRefreshFix from './ApproveRefreshFix';
import './styles.css';
import './transactions.css';

function Root() {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const refresh = () => setVersion(value => value + 1);
    window.addEventListener('expensepilot:refresh-app', refresh);
    return () => window.removeEventListener('expensepilot:refresh-app', refresh);
  }, []);

  return (
    <React.StrictMode>
      <App key={version} />
      <SyncEmailButton />
      <MonthlySpendingLimit />
      <ApproveRefreshFix />
    </React.StrictMode>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<Root />);
