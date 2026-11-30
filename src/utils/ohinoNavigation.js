export const NEW_SESSION_ID = 'new';

export function getOhinoTabId(route, tabStore) {
  const tabId = route?.query?.__tab;
  if (typeof tabId === 'string' && tabId) return tabId;
  if (typeof tabStore?.activeTabId === 'string' && tabStore.activeTabId) return tabStore.activeTabId;
  return '';
}

export function withOhinoTabQuery(route, extra = {}, tabStore) {
  const query = { ...extra };
  const tabId = getOhinoTabId(route, tabStore);
  if (tabId) query.__tab = tabId;
  return query;
}

export function isNewSessionId(sessionId) {
  if (!sessionId) return true;
  return sessionId === NEW_SESSION_ID || String(sessionId).startsWith('new-');
}

export function resolveOhinoTabPath(fullPath, tabId) {
  if (!fullPath) return `/ohino?__tab=${encodeURIComponent(tabId)}`;
  const [path, search] = fullPath.split('?');
  if (path === '/ohino' || path === '/ohino/') {
    return `/ohino?__tab=${encodeURIComponent(tabId)}`;
  }
  const params = new URLSearchParams(search || '');
  params.set('__tab', tabId);
  return `${path}?${params.toString()}`;
}

export function ohinoChatLocation(route, { sessionId, query = {} } = {}, tabStore) {
  return {
    name: 'ohino-chat',
    params: { sessionId: sessionId || NEW_SESSION_ID },
    query: withOhinoTabQuery(route, query, tabStore)
  };
}

export function ohinoHomeLocation(route, tabStore) {
  return {
    name: 'ohino',
    query: withOhinoTabQuery(route, {}, tabStore)
  };
}
