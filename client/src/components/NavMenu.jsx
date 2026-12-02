import { useId, useRef, useState } from 'react'

export default function NavMenu({ as: Container, className, brand, children }) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const toggle = useRef(null)

  function closeMenu() {
    if (!open) return
    setOpen(false)
    toggle.current?.focus({ preventScroll: true })
  }

  return (
    <Container
      className={className}
      onKeyDown={(event) => {
        if (event.key === 'Escape') closeMenu()
      }}
      onClick={(event) => {
        const button = event.target.closest('button')
        if (button && button !== toggle.current) closeMenu()
      }}
    >
      {brand}
      <button
        ref={toggle}
        type="button"
        className="nav-toggle"
        aria-label={open ? 'Закрыть меню' : 'Открыть меню'}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true" />
      </button>
      <div id={menuId} className="nav-menu" data-open={open}>
        {children}
      </div>
    </Container>
  )
}
