import ExpoModulesCore
import UIKit

public final class EidolonUiModule: Module {
  public func definition() -> ModuleDefinition {
    Name("EidolonUi")

    // iOS 26 softens a scroll view's edges where a bar or the keyboard meets them. A list drawn
    // upside down gets that blur on its other end, over the lines being read and as deep as the
    // keyboard is tall. React Native has no prop for it, and react-native-screens reaches only
    // the first scroll view of a screen's first-child chain.
    AsyncFunction("hideScrollEdgeEffects") { (tag: Int) in
      #if compiler(>=6.2) // Xcode 26
      if #available(iOS 26.0, *) {
        guard
          let view = self.appContext?.findView(withTag: tag, ofType: UIView.self),
          let scrollView = Self.scrollView(in: view)
        else {
          return
        }
        scrollView.topEdgeEffect.isHidden = true
        scrollView.bottomEdgeEffect.isHidden = true
        scrollView.leftEdgeEffect.isHidden = true
        scrollView.rightEdgeEffect.isHidden = true
      }
      #endif
    }
    .runOnQueue(.main)
  }

  /// React Native's scroll view component is a plain view holding the scroll view.
  private static func scrollView(in view: UIView) -> UIScrollView? {
    if let scrollView = view as? UIScrollView {
      return scrollView
    }
    for subview in view.subviews {
      if let found = scrollView(in: subview) {
        return found
      }
    }
    return nil
  }
}
