/**
 * Release scope: the first release streams with a server address and stream key typed by hand.
 * Account linking (YouTube, CHZZK, SOOP, FLEXTV) needs a developer registration and was not confirmed
 * against the real services, so its screens stay hidden unless switched on for tests and development.
 */
export const accountLinkEnabled = (): boolean => window.localStorage.getItem('feature.accountLink') === 'on';
