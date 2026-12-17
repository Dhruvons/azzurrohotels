import '@fontsource-variable/plus-jakarta-sans';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, RouterProvider } from 'react-router-dom';
import { Shell } from './layout';
import { Activity } from './pages/Activity';
import { Guests } from './pages/Guests';
import { Messages } from './pages/Messages';
import { Notices } from './pages/Notices';
import { Overview } from './pages/Overview';
import { Photos } from './pages/Photos';
import { Rooms } from './pages/Rooms';
import { System } from './pages/System';
import { Tasks } from './pages/Tasks';
import { StaffChat } from './staff/StaffChat';
import { HotelProvider } from './store';

const router = createHashRouter([
  {
    element: <Shell />,
    children: [
      { path: '/', element: <Overview /> },
      { path: '/rooms', element: <Rooms /> },
      { path: '/guests', element: <Guests /> },
      { path: '/messages', element: <Messages /> },
      { path: '/tasks', element: <Tasks /> },
      { path: '/notices', element: <Notices /> },
      { path: '/photos', element: <Photos /> },
      { path: '/activity', element: <Activity /> },
      { path: '/system', element: <System /> },
      { path: '*', element: <Overview /> },
    ],
  },
]);

// The same page serves the staff phone chat at /staff.
const staff = location.pathname.replace(/\/+$/, '') === '/staff';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {staff ? (
      <StaffChat />
    ) : (
      <HotelProvider>
        <RouterProvider router={router} />
      </HotelProvider>
    )}
  </StrictMode>,
);
