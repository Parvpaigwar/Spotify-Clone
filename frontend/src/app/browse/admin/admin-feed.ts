// Icons / verbs of the admin activity feed (Activity tab, a listener's page).
export const FEED_KINDS = [
  { id: '', label: 'Everything' }, { id: 'play', label: 'Plays' }, { id: 'like', label: 'Likes' },
  { id: 'search', label: 'Searches' }, { id: 'signup', label: 'Signups' }, { id: 'playlist', label: 'Playlists' },
  { id: 'report', label: 'Reports' }, { id: 'follow', label: 'Follows' }, { id: 'blend', label: 'Blends' },
];
const ICON: Record<string, string> = {
  play: 'fa-solid fa-play', like: 'fa-solid fa-heart', playlist: 'fa-solid fa-list', starter: 'fa-solid fa-gift',
  signup: 'fa-solid fa-user-plus', search: 'fa-solid fa-magnifying-glass', report: 'fa-solid fa-bug',
  follow: 'fa-solid fa-user-group', blend: 'fa-solid fa-bone',
};
const VERB: Record<string, string> = {
  play: 'played', like: 'liked', playlist: 'made the playlist', starter: 'got the starter playlist',
  signup: 'joined Marrow', search: 'searched', report: 'sent a report', follow: 'followed', blend: 'joined the Blend',
};
export const feedIcon = (kind: string) => ICON[kind] || 'fa-solid fa-bone';
export const feedVerb = (kind: string) => VERB[kind] || kind;
