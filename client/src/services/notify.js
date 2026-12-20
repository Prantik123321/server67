// Notification sounds + desktop notifications, honouring per-user settings and per-conversation mute.
import { conversationTitle, messagePreview } from './format.js';

export function createNotifier({ store, bridge, playAudio, isFocused = () => document.hasFocus() }) {
  const play = playAudio || ((name) => { const a = new Audio(`/assets/sounds/${name}.wav`); a.volume = 0.7; return a.play(); });
  const sound = (name) => { try { Promise.resolve(play(name)).catch(() => {}); } catch { /* autoplay blocked */ } };

  return {
    sent: () => store.state.me?.notificationSettings?.sound !== false && sound('sent'),
    /** Called with messages from other people that just arrived through sync. */
    incoming(messages) {
      const me = store.state.me;
      if (!me) return { sound: false, desktop: 0 };
      const settings = me.notificationSettings || {};
      let wantSound = null; let desktop = 0;
      for (const m of messages) {
        const conv = store.state.conversations.get(m.conversationId);
        if (!conv || conv.muted) continue;
        if (conv.type === 'group' && settings.groups === false) continue;
        const watching = store.state.activeId === conv.id && isFocused();
        if (watching) continue;
        if (settings.sound !== false) wantSound = conv.type === 'group' ? 'notification' : (wantSound || 'message');
        if (settings.desktop !== false && !isFocused() && desktop < 3) {
          const sender = conv.members.find((x) => x.userId === m.senderId)?.profile.displayName || '';
          bridge?.notify({
            title: conv.type === 'group' ? `${conversationTitle(conv, me.id)}` : sender || conversationTitle(conv, me.id),
            body: settings.preview === false ? 'New message' : messagePreview(m, conv.type === 'group' ? () => sender : () => ''),
            conversationId: conv.id,
          });
          desktop += 1;
        }
      }
      if (wantSound) sound(wantSound);
      return { sound: Boolean(wantSound), desktop };
    },
  };
}
