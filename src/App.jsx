import { useCallback, useEffect, useRef, useState } from 'react';
import { taskApi, session, roleFromToken } from './api/taskApi';
import AuthPage from './components/AuthPage';
import Sidebar from './components/Sidebar';
import TaskBoard from './components/TaskBoard';
import TaskModal from './components/TaskModal';
import './App.css';
import ProfileModal from './components/ProfileModal';
import AdminPanel from './components/AdminPanel';
import ProgressBar from './components/ProgressBar';
import ActivityPanel from './components/ActivityPanel';
import ConfirmDialog from './components/ConfirmDialog';
import TaskSkeleton from './components/TaskSkeleton';
import ListView from './components/ListView';
import CalendarView from './components/CalendarView';
import useUndoableDelete from './hooks/useUndoableDelete';
const PAGE_SIZE = 10; // tasks per page for the list and calendar, and per board column at first
const BOARD_STATUSES = ['TODO', 'IN_PROGRESS', 'DONE'];
const INITIAL_COLUMN_SIZE = { TODO: PAGE_SIZE, IN_PROGRESS: PAGE_SIZE, DONE: PAGE_SIZE };
const THEME_KEY = 'taskflow_theme';
const LAYOUTS = [
  ['board', 'Board'],
  ['list', 'List'],
  ['calendar', 'Calendar'],
];

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

// Light is the default; dark applies only when the user picks it
function readTheme() {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export default function App() {
  const [auth, setAuth] = useState(() => session.get());
  const [tasks, setTasks] = useState([]);
  const [pageNo, setPageNo] = useState(0); // 0-based page number
  const [total, setTotal] = useState(0);
  const [columnSize, setColumnSize] = useState(INITIAL_COLUMN_SIZE); // tasks loaded per board column
  const [columnTotals, setColumnTotals] = useState({});
  const [overdueTotal, setOverdueTotal] = useState(0);
  const [summary, setSummary] = useState(null);
  const [search, setSearch] = useState('');
  const [priority, setPriority] = useState('');
  const [due, setDue] = useState('all'); // 'all' | 'today' | 'overdue'
  const [sort, setSort] = useState('due'); // 'due' | 'priority' | 'newest'
  const [layout, setLayout] = useState('board'); // 'board' | 'list' | 'calendar'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const [modal, setModal] = useState(null); // { status } to create, { task } to edit
  const [confirmTask, setConfirmTask] = useState(null);
  const [showProfile, setShowProfile] = useState(false);
  const [view, setView] = useState('tasks'); // 'tasks', 'admin' or 'activity'
  const [theme, setTheme] = useState(readTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // storage unavailable
    }
  }, [theme]);

  // options: { duration, action: { label, onClick } } for toasts that need a button
  const showToast = (message, type = 'success', { duration = 3000, action } = {}) => {
    clearTimeout(toastTimer.current);
    setToast({ message, type, action });
    toastTimer.current = setTimeout(() => setToast(null), duration);
  };

  const deletion = useUndoableDelete(showToast);

  const logout = useCallback(() => {
    session.clear();
    setAuth(null);
    setTasks([]);
    setSummary(null);
  }, []);

  // Set by the API layer when a saved token is rejected
  useEffect(() => {
    window.addEventListener('session-expired', logout);
    return () => window.removeEventListener('session-expired', logout);
  }, [logout]);

  // Changing a search, filter or the sort starts again from the first page
  const resetPaging = () => {
    setPageNo(0);
    setColumnSize(INITIAL_COLUMN_SIZE);
  };

  // Board: each column loads its own tasks, and the server filters and sorts them.
  // List and calendar: one page of tasks at a time.
  const refresh = useCallback(async () => {
    if (!auth) return;
    setLoading(true);
    setError('');
    const filters = { search, priority, due, sort };
    try {
      const [stats, overdue, lists] = await Promise.all([
        taskApi.summary(),
        taskApi.list({ due: 'overdue', size: 1, page: 0 }), // full overdue count, not just this page
        layout === 'board'
          ? Promise.all(
              BOARD_STATUSES.map((status) =>
                taskApi.list({ ...filters, status, size: columnSize[status], page: 0 }),
              ),
            )
          : Promise.all([taskApi.list({ ...filters, size: PAGE_SIZE, page: pageNo })]),
      ]);
      if (layout === 'board') {
        setTasks(lists.flatMap((p) => p.content));
        setColumnTotals(
          Object.fromEntries(BOARD_STATUSES.map((status, i) => [status, lists[i].totalElements])),
        );
      } else {
        setTasks(lists[0].content);
        setTotal(lists[0].totalElements);
      }
      setOverdueTotal(overdue.totalElements);
      setSummary(stats);
    } catch (err) {
      setError(`Could not load tasks: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, [auth, search, priority, due, sort, layout, pageNo, columnSize]);

  useEffect(() => {
    const timer = setTimeout(refresh, 300);
    return () => clearTimeout(timer);
  }, [refresh]);

  async function run(action, message) {
    try {
      await action();
      showToast(message);
      refresh();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  const handleSave = (id, data) => {
    setModal(null);
    return id
      ? run(() => taskApi.update(id, data), 'Task saved')
      : run(() => taskApi.create(data), 'Task created');
  };

  const handleMove = (id, status) =>
    run(() => taskApi.update(id, { status }), 'Task moved');

  // Asks first; the delete itself waits in the undo window after confirming
  const handleDelete = (id) => {
    const task = tasks.find((t) => t.id === id);
    if (task) setConfirmTask(task);
  };

  const confirmDelete = () => {
    const task = confirmTask;
    setConfirmTask(null);
    deletion.scheduleDelete({
      task,
      remove: (t) => taskApi.remove(t.id),
      onDone: refresh,
    });
  };

  const handleRollover = async () => {
    try {
      const { rolledOver } = await taskApi.rollover();
      showToast(`${rolledOver} overdue task(s) moved to today`);
      refresh();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  if (!auth) {
    return (
      <AuthPage
        onAuthenticated={(res) => {
          session.save(res);
          setAuth(session.get());
        }}
      />
    );
  }

  const isAdmin = roleFromToken(auth.token) === 'ADMIN';
  const showAdmin = isAdmin && view === 'admin';
  const showActivity = isAdmin && view === 'activity';

  const stats = summary && [
    ['Total', summary.total],
    ['To Do', summary.todo],
    ['In Progress', summary.inProgress],
    ['Done', summary.done],
    ['Overdue', overdueTotal],
  ];

  // The server filters and sorts; tasks waiting in the undo window are hidden
  const visible = tasks.filter((t) => !deletion.hiddenIds.has(t.id));
  const overdueCount = overdueTotal;

  const handlers = {
    onEdit: (task) => setModal({ task }),
    onDelete: handleDelete,
  };

  return (
    <div className="layout">
      <Sidebar
        user={auth.user}
        search={search}
        onSearch={(value) => { setSearch(value); resetPaging(); }}
        onLogout={logout}
        onOpenProfile={() => setShowProfile(true)}
        view={view}
        onView={setView}
        isAdmin={isAdmin}
      />

      <main className="main">
        {showAdmin ? (
          <AdminPanel onToast={showToast} />
        ) : showActivity ? (
          <ActivityPanel />
        ) : (
          <>
        <header className="page-header">
          <div>
            <h1>Tasks</h1>
            <p className="subtitle">
              {greeting()}, {auth.user.name.split(' ')[0]}
            </p>
          </div>
          <div className="page-actions">
            <select value={priority} onChange={(e) => { setPriority(e.target.value); resetPaging(); }} aria-label="Priority">
              <option value="">All priorities</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
            <select value={due} onChange={(e) => { setDue(e.target.value); resetPaging(); }} aria-label="Due date">
              <option value="all">Any due date</option>
              <option value="today">Due today</option>
              <option value="overdue">Overdue only</option>
            </select>
            <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort by">
              <option value="due">Sort: due date</option>
              <option value="priority">Sort: priority</option>
              <option value="newest">Sort: newest</option>
            </select>
            <div className="segmented" role="group" aria-label="Layout">
              {LAYOUTS.map(([key, label]) => (
                <button
                  key={key}
                  className={layout === key ? 'active' : ''}
                  aria-pressed={layout === key}
                  onClick={() => setLayout(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button className="outline" onClick={handleRollover}>Roll over overdue</button>
            <button className="primary" onClick={() => setModal({ status: 'TODO' })}>
              + Add Task
            </button>
          </div>
        </header>

        {stats && (
          <div className="summary">
            {stats.map(([label, value]) => (
              <div className="stat" key={label}>
                <span>{value}</span>
                {label}
              </div>
            ))}
          </div>
        )}

        {summary && <ProgressBar done={summary.done} total={summary.total} />}

        {error && <div className="banner error">{error}</div>}

        {overdueCount > 0 && (
          <div className="overdue-banner" role="alert">
            <span>
              ⚠ {overdueCount} {overdueCount === 1 ? 'task is' : 'tasks are'} overdue
            </span>
            <button
              className="outline"
              onClick={() => { setDue(due === 'overdue' ? 'all' : 'overdue'); resetPaging(); }}
            >
              {due === 'overdue' ? 'Show all tasks' : 'Show overdue'}
            </button>
          </div>
        )}

        {loading && tasks.length === 0 ? (
          <TaskSkeleton />
        ) : layout === 'list' ? (
          <ListView tasks={visible} {...handlers} />
        ) : layout === 'calendar' ? (
          <CalendarView tasks={visible} onEdit={handlers.onEdit} />
        ) : (
          <TaskBoard
            tasks={visible}
            totals={columnTotals}
            onShowMore={(status) =>
              setColumnSize((sizes) => ({ ...sizes, [status]: sizes[status] + PAGE_SIZE }))
            }
            onMove={handleMove}
            onAdd={(status) => setModal({ status })}
            onEdit={handlers.onEdit}
            onDelete={handlers.onDelete}
          />
        )}

        {layout !== 'board' && total > PAGE_SIZE && (
          <nav className="pager" aria-label="Task pages">
            <button
              className="outline"
              disabled={pageNo === 0}
              onClick={() => setPageNo((p) => p - 1)}
            >
              Previous
            </button>
            <span>Page {pageNo + 1} of {Math.ceil(total / PAGE_SIZE)}</span>
            <button
              className="outline"
              disabled={(pageNo + 1) * PAGE_SIZE >= total}
              onClick={() => setPageNo((p) => p + 1)}
            >
              Next
            </button>
          </nav>
        )}
          </>
        )}
      </main>

      {modal && (
        <TaskModal
          task={modal.task}
          defaultStatus={modal.status}
          onSave={(data) => handleSave(modal.task?.id, data)}
          onClose={() => setModal(null)}
        />
      )}

      {confirmTask && (
        <ConfirmDialog
          title="Delete this task?"
          message={`"${confirmTask.title}" will be removed in a few seconds. You can undo before then.`}
          confirmLabel="Delete"
          danger
          onConfirm={confirmDelete}
          onCancel={() => setConfirmTask(null)}
        />
      )}

      {toast && (
        <div className={`toast ${toast.type}`} role="status">
          <span>{toast.message}</span>
          {toast.action && (
            <button className="toast-action" onClick={toast.action.onClick}>
              {toast.action.label}
            </button>
          )}
        </div>
      )}

      {showProfile && (
        <ProfileModal
          theme={theme}
          onThemeChange={setTheme}
          onClose={() => setShowProfile(false)}
          onUpdated={(user) => {
            session.setUser(user);
            setAuth(session.get());
          }}
        />
      )}
    </div>
  );
}
