import { expect, test } from "bun:test"
import {
  worktableMenuGroups,
  type CloudDirectory,
  type MenuGroup,
} from "./worktable-menu"

const linked = (
  id: string,
  extra: Partial<CloudDirectory["linked"][number]> = {}
) => ({
  id: `wl_${id.padEnd(32, "0")}`,
  name: id,
  device: "office-mac",
  state: "online",
  openUrl: `https://${id}.example/`,
  ...extra,
})

const directory = (device?: string): CloudDirectory => ({
  cloudOrigin: "https://cloud.example",
  ...(device ? { device } : {}),
  worktables: [
    { id: "hosted_team", name: "Team" },
    { id: "hosted_lab", name: "Lab" },
  ],
  linked: [
    // This Mac's own linked folder, and a copy of it on another device.
    linked("studio", { device: "this-mac", localWorkspaceId: "ws_studio" }),
    linked("copy", { localWorkspaceId: "ws_studio" }),
    linked("home", { device: "home-server" }),
    linked("office", { state: "offline" }),
    linked("unsafe", { openUrl: "javascript:alert(1)" }),
    // Loopback addresses: another device's, and another folder on this Mac.
    linked("laptop", { device: "laptop", openUrl: "http://127.0.0.1:7480/" }),
    linked("scratch", {
      device: "this-mac",
      openUrl: "http://localhost:7481/",
    }),
  ],
})

/** What a person reads in each group, and what each row does. */
const shown = (groups: MenuGroup[]) =>
  groups.map(({ label, rows }) => [
    label,
    rows.map((row) =>
      row.kind === "device"
        ? `${row.name} · ${row.online ? row.device : "Offline"} → ${row.href ?? "-"}`
        : row.kind === "hosted"
          ? `${row.name}${row.current ? " ✓" : ""} → ${row.href}`
          : `${row.name}${row.linked ? " [Link]" : ""}${row.current ? " ✓" : ""}`
    ),
  ])

const thisMac = [
  { id: "ws_studio", name: "Studio", linked: true, current: true },
  { id: "ws_client", name: "Client Work", linked: false, current: false },
]

test("Desktop lists this Mac, then other devices, then Cloud, each only when it has entries", () => {
  expect(
    shown(
      worktableMenuGroups({
        surface: "desktop",
        data: { thisMac, directory: directory("this-mac") },
        localIds: thisMac.map((worktable) => worktable.id),
        currentHostedId: null,
        onDevice: true,
      })
    )
  ).toEqual([
    ["On This Mac", ["Studio [Link] ✓", "Client Work"]],
    [
      "Other Devices",
      [
        "copy · office-mac → https://copy.example/",
        "home · home-server → https://home.example/",
        // Offline rows, addresses that aren't web pages, and another
        // device's loopback address don't open; this Mac's own does.
        "office · Offline → -",
        "unsafe · office-mac → -",
        "laptop · laptop → -",
        "scratch · this-mac → http://localhost:7481/",
      ],
    ],
    [
      "Worktable Cloud",
      [
        "Team → https://cloud.example/t/hosted_team/",
        "Lab → https://cloud.example/t/hosted_lab/",
      ],
    ],
  ])

  // Without a Cloud account the menu shows only this Mac, as before.
  expect(
    shown(
      worktableMenuGroups({
        surface: "desktop",
        data: { thisMac, directory: null },
        localIds: ["ws_studio", "ws_client"],
        currentHostedId: null,
        onDevice: true,
      })
    )
  ).toEqual([["On This Mac", ["Studio [Link] ✓", "Client Work"]]])
})
