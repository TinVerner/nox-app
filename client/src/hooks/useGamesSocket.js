import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

export function useGamesSocket(screen) {
  const [gamesReload, setGamesReload] = useState(0)
  const [notice, setNotice] = useState('')
  const [noticeKey, setNoticeKey] = useState(0)
  const screenRef = useRef(screen)
  screenRef.current = screen

  useEffect(() => {
    let socket
    let retry
    let closed = false
    let wasOpen = false
    // nginx рвёт тихий сокет через час, API может перезапуститься — переподключаемся сами.
    function connect() {
      try {
        socket = new WebSocket(api.replace(/^http/, 'ws') + '/ws')
      } catch {
        return
      }
      // После переподключения перечитываем расписание: события за время обрыва потеряны.
      socket.onopen = () => {
        if (wasOpen) setGamesReload((n) => n + 1)
        wasOpen = true
      }
      socket.onclose = () => {
        if (!closed) retry = window.setTimeout(connect, 3000)
      }
      socket.onmessage = (event) => {
        let data
        try {
          data = JSON.parse(event.data)
        } catch {
          return
        }
        if (data?.type !== 'games') return
        if (data.notice) {
          setNotice(data.notice)
          setNoticeKey((key) => key + 1)
        }
        const current = screenRef.current
        if (current !== 'games' && current !== 'home') return
        setGamesReload((n) => n + 1)
      }
    }
    connect()
    return () => {
      closed = true
      window.clearTimeout(retry)
      socket?.close()
    }
  }, [])

  useEffect(() => {
    if (!notice) return undefined
    const timer = window.setTimeout(() => setNotice(''), 4000)
    return () => window.clearTimeout(timer)
  }, [notice, noticeKey])

  return { gamesReload, notice, setNotice }
}
