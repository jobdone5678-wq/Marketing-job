/* Service worker for NextKinHR Web Push (RTR follow-up reminders). */

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (err) {
    payload = { title: 'NextKinHR', body: event.data ? event.data.text() : '' };
  }

  const title = payload.title || 'NextKinHR';
  const options = {
    body: payload.body || '',
    icon: payload.icon || '/icon-192.png',
    badge: payload.badge || '/icon-192.png',
    tag: payload.tag || undefined,
    data: { url: payload.url || '/dashboard/rtr' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/dashboard/rtr';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          try {
            const url = new URL(client.url);
            if (url.pathname.startsWith('/dashboard')) {
              client.focus();
              if ('navigate' in client) client.navigate(targetUrl);
              return undefined;
            }
          } catch (err) {
            /* ignore malformed client URLs */
          }
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return undefined;
    }),
  );
});
