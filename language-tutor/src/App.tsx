import { Navigate, Outlet, Route, Routes, useParams } from 'react-router';
import Header from './components/Header';
import { tutors } from './data/tutors';
import TutorPickerPage from './pages/TutorPickerPage';
import LevelPickerPage from './pages/LevelPickerPage';
import LessonPage from './pages/LessonPage';
import TutorIntroductionPage from './pages/TutorIntroductionPage';
import { lazy, Suspense } from 'react';
import { GoogleCallback, RequireAccount } from './account/AccountProvider';
const LearningPage = lazy(() => import('./account/LearningPage'));

function TutorRoute() {
  const { tutorId } = useParams();
  const tutor = tutors.find((candidate) => candidate.id === tutorId);
  if (!tutor) return <Navigate to="/" replace />;

  return <Outlet key={tutor.id} context={tutor} />;
}

export default function App() {
  return (
    <div className="app-shell">
      <Header />
      <Routes>
        <Route path="/" element={<TutorPickerPage />} />
        <Route path="/auth/callback" element={<GoogleCallback />} />
        <Route path="/learning" element={<RequireAccount><Suspense fallback={<p className="account-page" role="status">Opening your notes…</p>}><LearningPage /></Suspense></RequireAccount>} />
        <Route path="/tutors/:tutorId" element={<TutorRoute />}>
          <Route index element={<Navigate to="level" replace />} />
          <Route path="level" element={<RequireAccount><LevelPickerPage /></RequireAccount>} />
          <Route path="lesson" element={<RequireAccount><LessonPage /></RequireAccount>} />
          <Route path="introduction" element={<TutorIntroductionPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}
