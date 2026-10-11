import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import SyncEmailButton from './SyncEmailButton';
import MonthlySpendingLimit from './MonthlySpendingLimit';
import ApproveRefreshFix from './ApproveRefreshFix';
import './styles.css';
import './transactions.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
    <SyncEmailButton />
    <MonthlySpendingLimit />
    <ApproveRefreshFix />
  </React.StrictMode>,
);
