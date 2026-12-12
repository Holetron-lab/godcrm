import google from './google.js';

const driveReadonly = 'https://www.googleapis.com/auth/drive.readonly';
const scope = (name) => `https://www.googleapis.com/auth/${name}`;

const googleAgent = {
  ...google,
  slug: 'google_agent',
  display_name: 'Google agent',
  client_env: { id: 'GOOGLE_AGENT_CLIENT_ID', secret: 'GOOGLE_AGENT_CLIENT_SECRET' },
  scopes_default: ['openid', 'email', 'profile', driveReadonly],
  scopes_choices: [
    { label: 'OpenID', value: 'openid' },
    { label: 'Email', value: 'email' },
    { label: 'Profile', value: 'profile' },
    { label: 'Gmail (read-only)', value: scope('gmail.readonly') },
    { label: 'Drive (read-only)', value: driveReadonly },
    { label: 'Docs (read-only)', value: scope('documents.readonly') },
    { label: 'Sheets (read-only)', value: scope('spreadsheets.readonly') },
    { label: 'Slides (read-only)', value: scope('presentations.readonly') },
    { label: 'Calendar list (read-only)', value: scope('calendar.calendarlist.readonly') },
    { label: 'Calendar free/busy', value: scope('calendar.events.freebusy') },
    { label: 'Calendar events (read-only)', value: scope('calendar.events.readonly') },
    { label: 'Chat spaces (read-only)', value: scope('chat.spaces.readonly') },
    { label: 'Chat memberships (read-only)', value: scope('chat.memberships.readonly') },
    { label: 'Chat messages (read-only)', value: scope('chat.messages.readonly') },
    { label: 'Chat read state', value: scope('chat.users.readstate') },
    { label: 'Tasks (read-only)', value: scope('tasks.readonly') },
    { label: 'People directory (read-only)', value: scope('directory.readonly') },
    { label: 'People profile', value: scope('userinfo.profile') },
    { label: 'Contacts (read-only)', value: scope('contacts.readonly') },
    { label: 'Gmail compose (write)', value: scope('gmail.compose') },
    { label: 'Gmail modify (write)', value: scope('gmail.modify') },
    { label: 'Gmail settings (write)', value: scope('gmail.settings.basic') },
    { label: 'Drive files (write)', value: scope('drive.file') },
    { label: 'Docs (write)', value: scope('documents') },
    { label: 'Sheets (write)', value: scope('spreadsheets') },
    { label: 'Slides (write)', value: scope('presentations') },
    { label: 'Calendar events (write)', value: scope('calendar.events') },
    { label: 'Chat messages (write)', value: scope('chat.messages.create') },
    { label: 'Chat space settings (write)', value: scope('chat.users.spacesettings') },
    { label: 'Tasks (write)', value: scope('tasks') },
  ],
  validateBody({ scopes } = {}) {
    const allowed = new Set(googleAgent.scopes_choices.map((choice) => choice.value));
    if (scopes !== undefined && (!Array.isArray(scopes) || scopes.some((scope) => !allowed.has(scope)))) {
      return { ok: false, error: 'google_agent accepts only the declared scopes' };
    }
    return { ok: true };
  },
};

export default googleAgent;
