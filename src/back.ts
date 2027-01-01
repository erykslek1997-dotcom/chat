import { useEffect, useRef } from 'react'

// „Cofnij” jak w aplikacji: każde otwarte okienko albo karta to jeden krok wstecz
const stack: (() => void)[] = []
let pending = 0 // kroki do zdjęcia z historii (okienko zamknięte przyciskiem)
let moving = 0  // trwa nasze cofnięcie w historii; do jego końca nie wolno dokładać kroków
let later = 0   // kroki, które czekają na koniec cofnięcia
const arrived = () => { clearTimeout(moving); moving = 0; for (; later; later--) history.pushState(stack.length - later + 1, '') }
const back = (n: number) => { moving = window.setTimeout(arrived, 1000); history.go(-n) }
addEventListener('popstate', () => { if (moving) arrived(); else stack.pop()?.() })
if (history.state > 0) back(history.state) // po odświeżeniu strony: bez pustych kroków
const flush = () => { if (moving) { setTimeout(flush, 20); return } if (pending) back(pending); pending = 0 }
export function useBack(on: boolean, close: () => void) {
  const fn = useRef(close); fn.current = close
  useEffect(() => {
    if (!on) return
    let gone = false
    const f = () => { gone = true; fn.current() }
    stack.push(f)
    if (pending) pending-- // jedno okienko zastąpiło drugie: ten sam krok
    else if (moving) later++
    else history.pushState(stack.length, '')
    return () => {
      const i = stack.indexOf(f); if (gone || i < 0) return
      stack.splice(i, 1)
      if (later) later--; else if (!pending++) setTimeout(flush)
    }
  }, [on])
}
