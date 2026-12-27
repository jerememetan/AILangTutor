import { Link, NavLink } from 'react-router';
import { useAccount } from '../account/AccountProvider';

export default function Header() {
  const account = useAccount();
  const displayName = typeof account.user?.user_metadata.given_name === 'string' ? account.user.user_metadata.given_name : 'Learner';
  return (
    <header className="topbar">
      <Link className="brand" to="/" aria-label="Go to tutor selection">
        <img src='/favicon.png'></img>
        <span>verba</span>
      </Link>
      <nav className="topnav" aria-label="Main navigation">
        <NavLink className="nav-link" to="/learning">My learning</NavLink>
        <NavLink className="nav-link" to="/" end>Explore</NavLink>
      </nav>
      <div className="account-controls">
        {account.loading ? <span className="account-status">Connecting…</span> : account.user ? <>
          <Link className="profile-button" style={{ display: 'grid', placeItems: 'center' }} to="/learning" aria-label={`${displayName}’s learning`}>{displayName[0].toUpperCase()}</Link>
          <button onClick={() => void account.signOut()}>Sign out</button>
        </> : <Link className="account-signin account-status" to="/learning">Sign in</Link>}
        {account.error && account.user && <span className="account-status" role="alert">{account.error}</span>}
      </div>
    </header>
  );
}
