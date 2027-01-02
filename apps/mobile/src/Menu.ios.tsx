import { useEffect, useRef, useState } from "react"
import { findNodeHandle } from "react-native"
import {
  ActionCard,
  PickCard,
  type ActionSheetProps,
  type AnyAct,
  type PickProps,
} from "./actions"
import { lastSpot } from "./anchor"
import { useCover } from "./covered"
import { device, type MenuRow, type PhoneMenu } from "./device"
import { useCloseOnLeave } from "./over"
import { symbolOf } from "./symbols"

// The iPhone's own menus. They grow out of what was pressed, and lift what was
// held. `Menu.tsx` has Android's.

/** An iPhone's menu is gone once it led somewhere, so nothing leads back to it. */
export const backToMenu = (_: () => void): (() => void) | undefined => undefined

/** Shows a menu for as long as this is there. Says if the phone can't. */
function useMenu(
  menu: PhoneMenu,
  chosen: (id: number) => void,
  close: () => void
) {
  const [none, without] = useState(false)
  const latest = useRef({ chosen, close })
  latest.current = { chosen, close }
  useCloseOnLeave(close)
  useCover()
  // What was still being read as it opened shows once it is known.
  const shown = JSON.stringify(menu)
  const first = useRef(shown)
  useEffect(() => {
    if (shown === first.current) return
    first.current = shown
    void device.updateMenu(JSON.parse(shown) as PhoneMenu).catch(() => {})
  }, [shown])
  useEffect(() => {
    let here = true
    const spot = lastSpot()
    device
      .openMenu(
        menu,
        typeof spot === "string" || !spot ? spot : findNodeHandle(spot as never)
      )
      .then(
        (id) => {
          if (!here) return
          if (typeof id === "number") latest.current.chosen(id)
          else latest.current.close()
        },
        () => here && without(true)
      )
    return () => {
      here = false
      void device.closeMenu().catch(() => {})
    }
  }, [])
  return none
}

/** What can be done with a thing. */
export function ActionSheet(props: ActionSheetProps) {
  const { title, sub, quick = [], big = [], of, close } = props
  // Each choice by its number, whatever it is inside of.
  const runs: (() => void)[] = []
  const row = (act: AnyAct): MenuRow => {
    const { label, detail } = act
    const rest = { label, detail, symbol: symbolOf(act.icon) }
    if (act.of) return { id: -1, ...rest, rows: act.of.map(row) }
    const { on, danger, disabled, leads, run } = act
    const id = runs.push(() => {
      if (!leads) close()
      run()
    })
    return { id: id - 1, ...rest, on, danger, disabled }
  }
  const none = useMenu(
    {
      title,
      sub,
      quick: quick.map(({ label, on, run }) => {
        const id = runs.push(() => {
          close()
          run()
        })
        return { id: id - 1, label, on }
      }),
      big: big.map(row),
      rows: of.map(row),
    },
    (id) => runs[id]?.(),
    close
  )
  return none ? <ActionCard {...props} /> : null
}

/** One of a few. */
export function Pick(props: PickProps) {
  const { title, of, close } = props
  const none = useMenu(
    {
      title,
      rows: of.map(({ label, detail, on }, id) => ({ id, label, detail, on })),
    },
    (id) => {
      close()
      of[id]?.run()
    },
    close
  )
  return none ? <PickCard {...props} /> : null
}
