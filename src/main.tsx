import { createRoot } from 'react-dom/client';
import { SignIn } from './SignIn';
import { WorkspaceSession } from './WorkspaceSession';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('SAM root is missing');

createRoot(root).render(window.location.pathname.replace(/\/+$/, '') === '/sign-in' ? <SignIn /> : <WorkspaceSession />);
