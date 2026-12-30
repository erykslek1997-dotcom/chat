import { useEffect, useRef } from 'react'

// „Cofnij” jak w aplikacji: każde otwarte okienko albo karta to jeden krok wstecz
const stack: (() => void)[] = []
let pending = 0, skip = false
addEventListener('popstate', () => { if (skip) { skip = false; return } stack.pop()?.() })
if (history.state > 0) { skip = true; history.go(-history.state) } // po odświeżeniu strony: bez pustych kroków
const drop = () => { // zamknięte przyciskiem, a nie „cofnij”: zdejmujemy też krok z historii
  if (pending++) return
  setTimeout(() => { if (pending) { skip = true; history.go(-pending) } pending = 0 })
}
export function useBack(on: boolean, close: () => void) {
  const fn = useRef(close); fn.current = close
  useEffect(() => {
    if (!on) return
    let gone = false
    const f = () => { gone = true; fn.current() }
    stack.push(f)
    if (pending) pending--; else history.pushState(stack.length, '') // jedno okienko zastąpiło drugie: ten sam krok
    return () => { const i = stack.indexOf(f); if (!gone && i >= 0) { stack.splice(i, 1); drop() } }
  }, [on])
}
