import ExpoModulesCore
import UIKit

/// Around what scrolls: keeps iOS from blurring it at its edges, which the app
/// fades by itself. Upside down, as a thread is, the blur would cover all of it.
final class NoBlur: ExpoView {
  override func didAddSubview(_ view: UIView) {
    super.didAddSubview(view)
    guard #available(iOS 26.0, *), let scroll = scroller(view) else { return }
    scroll.topEdgeEffect.isHidden = true
    scroll.bottomEdgeEffect.isHidden = true
  }

  private func scroller(_ view: UIView) -> UIScrollView? {
    view as? UIScrollView ?? view.subviews.lazy.compactMap(scroller).first
  }
}
