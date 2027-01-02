import UIKit

/// The tab bar shows icons alone. This tells VoiceOver what each of them is, which
/// React Navigation has no option for.
@MainActor func nameTabs(_ names: [String], tries: Int = 20) {
  let windows = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows }.joined()
  let bars = windows.lazy.compactMap { $0.rootViewController.flatMap(tabBar) }
  if let bar = bars.first, name(bar, names) { return }
  // The bar is on its way.
  if tries > 0 {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { nameTabs(names, tries: tries - 1) }
  }
}

/// A newer bar is made of tabs, and an older one of pages.
@MainActor private func name(_ bar: UITabBarController, _ names: [String]) -> Bool {
  if #available(iOS 18.0, *), bar.tabs.count == names.count {
    for (tab, name) in zip(bar.tabs, names) { tab.accessibilityLabel = name }
    return true
  }
  guard let pages = bar.viewControllers, pages.count == names.count else { return false }
  for (page, name) in zip(pages, names) {
    page.tabBarItem.accessibilityLabel = name
    if #unavailable(iOS 26.0), page.tabBarItem.title?.isEmpty ?? true {
      // Before glass, an icon keeps its place over a name that isn't there.
      page.tabBarItem.imageInsets = UIEdgeInsets(top: 6, left: 0, bottom: -6, right: 0)
    }
  }
  return true
}

private func tabBar(in page: UIViewController) -> UITabBarController? {
  if let bar = page as? UITabBarController { return bar }
  return page.children.lazy.compactMap(tabBar).first
}
