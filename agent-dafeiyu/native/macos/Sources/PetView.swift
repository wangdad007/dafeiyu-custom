import AppKit
import QuartzCore

/// The pet's window. AppKit keeps a window's top edge below the menu bar,
/// but the upper part of this window is transparent room for the bubble, so
/// that limit stopped an upward drag while the pet itself was still about a
/// fifth of the screen down. The pet's own position is clamped by
/// PetGeometry.clamp instead.
final class PetPanel: NSPanel {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        frameRect
    }
}

/// Content view: composites the pet + status card and handles mouse interactions.
/// Uses a flipped coordinate system (top-left origin) to match the original
/// Qt helper's drawing math.
final class PetView: NSView {
    weak var controller: PetController? {
        didSet { bubbleView.controller = controller }
    }
    let petLayer = CALayer()
    let fadeLayer = CALayer()
    let bubbleView = BubbleView(frame: .zero)

    override init(frame: NSRect) {
        super.init(frame: frame)
        configureLayers()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        configureLayers()
    }

    private func configureLayers() {
        wantsLayer = true
        layer?.isOpaque = false
        layer?.contentsFormat = .RGBA8Uint
        for sprite in [fadeLayer, petLayer] {
            sprite.contentsFormat = .RGBA8Uint
            sprite.isOpaque = false
            sprite.magnificationFilter = .linear
            sprite.minificationFilter = .trilinear
            sprite.contentsGravity = .resize
            layer?.addSublayer(sprite)
        }
        fadeLayer.isHidden = true

        bubbleView.frame = bounds
        bubbleView.autoresizingMask = [.width, .height]
        addSubview(bubbleView, positioned: .above, relativeTo: nil)
        bubbleView.wantsLayer = true
        bubbleView.layer?.isOpaque = false
        bubbleView.layer?.contentsFormat = .RGBA8Uint
        bubbleView.layer?.zPosition = 1
    }

    /// Mouse-to-window grab offset, captured at mouseDown, used for 1:1 drag.
    private var grabOffset: NSPoint?
    private var windowOrigin: NSPoint?
    /// Whether this press may move the pet (锁定位置 / SHIFT+左键拖动).
    private var dragAllowed = true

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }

    override func mouseDown(with event: NSEvent) {
        guard let window = window else { return }
        controller?.catchFling()
        dragAllowed = controller?.canDrag(shiftHeld: event.modifierFlags.contains(.shift)) ?? true
        windowOrigin = window.frame.origin
        let mouse = NSEvent.mouseLocation
        grabOffset = NSPoint(x: mouse.x - window.frame.origin.x,
                             y: mouse.y - window.frame.origin.y)
    }

    override func mouseDragged(with event: NSEvent) {
        if controller?.aiming == true {
            controller?.updateSlingshot(cursor: NSEvent.mouseLocation)
            return
        }
        guard dragAllowed, let grabOffset = grabOffset,
              let windowOrigin = windowOrigin,
              let window = window else { return }
        // Use absolute screen coordinates so the drag tracks the cursor 1:1.
        // View-relative deltas would fight the moving window and feel laggy.
        let mouse = NSEvent.mouseLocation
        let newOrigin = NSPoint(x: mouse.x - grabOffset.x,
                                y: mouse.y - grabOffset.y)
        if !(controller?.dragging ?? false) {
            let manhattan = abs(newOrigin.x - windowOrigin.x)
                + abs(newOrigin.y - windowOrigin.y)
            if manhattan <= 5 { return }
            controller?.beginDrag()
        }
        window.setFrameOrigin(newOrigin)
        controller?.updateDrag()
    }

    override func mouseUp(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        let clickCount = event.clickCount
        let wasDragging = controller?.dragging ?? false
        grabOffset = nil
        windowOrigin = nil
        if wasDragging {
            controller?.endDrag()
        } else {
            controller?.handleClick(at: point, clickCount: clickCount)
        }
    }

    override func rightMouseDown(with event: NSEvent) {
        guard let controller = controller else { return }
        // 弹弓弹射: a right click while dragging aims instead of opening the menu.
        if controller.dragging {
            if !controller.toggleSlingshot(cursor: NSEvent.mouseLocation), let window = window {
                // Back to dragging from where the pointer is now, without a jump.
                let mouse = NSEvent.mouseLocation
                grabOffset = NSPoint(x: mouse.x - window.frame.origin.x, y: mouse.y - window.frame.origin.y)
            }
            return
        }
        controller.showMenu(with: event)
    }

    override func keyDown(with event: NSEvent) {
        // Esc cancels aiming (when the panel has keyboard focus).
        if event.keyCode == 53, controller?.aiming == true {
            controller?.cancelSlingshot()
            grabOffset = nil
            windowOrigin = nil
            return
        }
        super.keyDown(with: event)
    }

}

final class BubbleView: NSView {
    weak var controller: PetController?
    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
        controller?.drawCard(in: self)
    }
}
