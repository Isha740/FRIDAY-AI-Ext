self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : { title: 'Friday AI Approval', body: 'Action awaits your approval.' };
  event.waitUntil(
    self.registration.showNotification(data.title || 'Friday AI', {
      body: data.body || 'Review action details in Friday Approve.',
    })
  );
});
