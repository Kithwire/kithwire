#if canImport(UIKit)
  import UIKit

  /// A growing composer that caps its height and then scrolls without covering the conversation.
  @MainActor public final class KithwireComposerTextView: UITextView, UITextViewDelegate {
    private let placeholderLabel = UILabel()
    private var measuredHeight: CGFloat = 44
    public var onTextChange: (() -> Void)?
    public var placeholder: String? { didSet { placeholderLabel.text = placeholder } }
    public var attributedPlaceholder: NSAttributedString? {
      didSet { placeholderLabel.attributedText = attributedPlaceholder }
    }
    public override var font: UIFont? { didSet { placeholderLabel.font = font } }
    public override var text: String! { didSet { updateSize() } }
    public init() {
      super.init(frame: .zero, textContainer: nil)
      delegate = self
      font = .preferredFont(forTextStyle: .body)
      adjustsFontForContentSizeCategory = true
      textContainerInset = UIEdgeInsets(top: 11, left: 12, bottom: 11, right: 12)
      textContainer.lineFragmentPadding = 0
      isScrollEnabled = false
      placeholderLabel.adjustsFontForContentSizeCategory = true
      placeholderLabel.numberOfLines = 0
      placeholderLabel.isAccessibilityElement = false
      placeholderLabel.translatesAutoresizingMaskIntoConstraints = false
      placeholderLabel.isUserInteractionEnabled = false
      addSubview(placeholderLabel)
      NSLayoutConstraint.activate([
        placeholderLabel.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
        placeholderLabel.trailingAnchor.constraint(
          lessThanOrEqualTo: trailingAnchor, constant: -12),
        placeholderLabel.topAnchor.constraint(equalTo: topAnchor, constant: 11),
        placeholderLabel.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -11),
      ])
      layer.cornerRadius = 22
    }
    public required init?(coder: NSCoder) { fatalError("Use init()") }
    public override var intrinsicContentSize: CGSize {
      let height = sizeThatFits(
        CGSize(width: max(bounds.width, 100), height: .greatestFiniteMagnitude)
      ).height
      return CGSize(width: UIView.noIntrinsicMetric, height: min(132, max(44, height)))
    }
    public override func layoutSubviews() {
      super.layoutSubviews()
      updateSize()
    }
    public func textViewDidChange(_ textView: UITextView) {
      updateSize()
      onTextChange?()
    }
    private func updateSize() {
      placeholderLabel.isHidden = !text.isEmpty
      let height = sizeThatFits(
        CGSize(width: max(bounds.width, 100), height: .greatestFiniteMagnitude)
      ).height
      if isScrollEnabled != (height > 132) { isScrollEnabled = height > 132 }
      let capped = min(132, max(44, height))
      if abs(capped - measuredHeight) > 0.5 {
        measuredHeight = capped
        invalidateIntrinsicContentSize()
      }
    }
  }
#endif
