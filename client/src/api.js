export const api = typeof window !== 'undefined' ? window.location.origin : ''

export function apiFetch(path, options = {}) {
  return fetch(api + path, {
    ...options,
    credentials: 'include',
  })
}
