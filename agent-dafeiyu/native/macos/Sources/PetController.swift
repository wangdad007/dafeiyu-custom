import AppKit
import QuartzCore
import UserNotifications

/// Native AppKit companion controller. Implements the full BigFish feature set
/// on Apple's official APIs:
/// - Borderless transparent NSPanel, `fullScreenAuxiliary` + `canJoinAllSpaces`
///   + `.floating` level, re-asserted on Space or app changes.
/// - Faithful port of the Qt helper's status card, multi-task card, animation
///   model, drag/click interactions, right-click menu,
///   idle micro-animations and layout persistence.
/// - Apple official permission handling (UserNotifications + Accessibility).
final class PetController: NSObject {
    static let labels: [String: String] = [
        "IDLE": "休息中",
        "THINKING": "思考中",
        "WORKING": "干活中",
        "WAITING": "等你呢",
        "SUCCESS": "完成啦",
        "ERROR": "出问题了",
        "DISCONNECTED": "已断开",
    ]

    static let statusColors: [String: (bg: String, fg: String)] = [
        "SUCCESS": ("#D9F7E4", "#12B85A"),
        "ERROR": ("#FDE3E3", "#E5484D"),
        "WAITING": ("#FFF0CE", "#D88A00"),
        "THINKING": ("#E2ECFF", "#4C78E8"),
        "WORKING": ("#DDEBFF", "#3478F6"),
        "DISCONNECTED": ("#ECEEF1", "#7B818A"),
    ]

    static let persistentStates: Set<String> = ["THINKING", "WORKING", "WAITING", "ERROR"]

    let model: ClipPlayer
    let assetRoot: URL
    private typealias ActionGroup = (label: String, items: [(label: String, clip: String, line: String)])
    private let parsedActionMenuGroups: [ActionGroup]
    private let parsedMoveClips: [String: (stride: CGFloat, curve: [Double])]
    let layoutURL: URL
    var webuiURL: String
    var openLabel = ProcessInfo.processInfo.environment["DAFEIYU_OPEN_LABEL"] ?? "打开 DSH"
    var balanceSummary = ""
    var whisperLevel = ""
    var characters: [(id: String, name: String)] = []
    var character = ""
    /// Fallback right-click "动作" menu for manifests without "actionMenu".
    static let actionMenu: [(label: String, clip: String, line: String)] = [
        ("摸摸头", "head_pat", "好啦好啦，知道你喜欢我~"),
        ("戳一戳", "poke", "戳我干嘛，任务还在跑呢"),
        ("摸尾巴", "tail", "尾巴不是进度条啦！"),
        ("吃 Token", "eat_token", "Token 真好吃~"),
        ("伸懒腰", "idle_stretch", "伸个懒腰，舒服~"),
        ("打哈欠", "idle_yawn", "啊——有点困了"),
        ("庆祝一下", "success", "耶！"),
    ]
    static let whisperMenu: [(label: String, level: String)] = [
        ("关闭", "off"), ("偶尔说（15～30 分钟）", "low"), ("话多（5～10 分钟）", "high"),
    ]
    let eventLogURL: URL?
    let snapshotURL: URL?

    private let frameCache: PetFrameCache
    private let maxFrameWidth: CGFloat
    private let maxFrameHeight: CGFloat
    /// Wide props can exceed the pet's own frame; reserve room even before playing them.
    private let maxClipWidth: CGFloat
    private let pixelScale: CGFloat
    private let bubbleHeadroom: CGFloat
    private struct PrefetchContext: Equatable {
        let clip: String
        let targetMaxPixelSize: CGFloat
        let advancing: Bool
    }
    private var prefetchContext: PrefetchContext?
    private var prefetchedFrameIndex: Int?

    private(set) var panel: NSPanel?
    private(set) var contentView: PetView?

    var scale: Double
    var bubbleScale: Double
    var reducedMotion: Bool
    var activityLevel: String
    var soundEnabled: Bool
    var bubbleMode: String
    var bubbleStates: [String]

    // Durable status
    var displayState = "IDLE"
    var statusState = "IDLE"
    var statusMessage = "我在这儿等新任务哦"
    var statusDetail = "DSH · 等待下一次任务"
    var statusDeadlineMs: Int? {
        didSet { if statusDeadlineMs != nil && animTimer == nil { syncAnimTimer() } }
    }
    var overlayState: String?
    var overlayMessage = ""
    var overlayDetail = ""
    var overlayDeadlineMs: Int? {
        didSet { if overlayDeadlineMs != nil && animTimer == nil { syncAnimTimer() } }
    }
    var task = ""
    var tasks: [[String: Any]] = []

    // Geometry (pet anchor in AppKit bottom-left coordinates)
    private var petX: CGFloat = 0
    private var petY: CGFloat = 0

    private(set) var dragging = false

    private var animTimer: Timer?
    private enum AnimationCadence: Equatable {
        case motion, deadlines, clip(nextFrameAt: Int)
    }
    private var animationCadence: AnimationCadence?
    private var frameTimeRemainder = 0.0
    private enum InactiveReason: Hashable { case sleeping, locked, inactiveSession }
    private var inactiveReasons: Set<InactiveReason> = []
    private var screenInactive = false
    private var workspaceObservers: [NSObjectProtocol] = []
    private var screenLockObservers: [NSObjectProtocol] = []
    private var globalMouseMonitor: Any?
    private var localMouseMonitor: Any?
    private var keepFrontTimer: Timer?
    private var clickThroughTimer: Timer?
    private struct ClickThroughState: Equatable {
        let mouse: NSPoint
        let panelFrame: NSRect
        let petX: CGFloat
        let petY: CGFloat
        let bubbleRect: NSRect?
        let dockEdge: String?
    }
    private var lastClickThroughState: ClickThroughState?
    /// A native menu runs its own tracking loop; keep the panel interactive
    /// until it closes so the timer cannot steal the selection click.
    private var menuOpen = false
    private var lastTickMs: Int
    private var dragPetOffsetX: CGFloat = 0
    private var dragPetOffsetY: CGFloat = 8
    private var fadeFromFrame: String?
    private var fadeStarted: CFTimeInterval = 0
    private var fadeDuration: Double = 0.15
    /// The screen side the pet is docked on, as the daemon decided, or nil.
    private var dockEdge: String?
    /// 边缘探头: after a click the docked pet stands upright for a while.
    private var dockEngaged = false
    /// Where the pet goes when it comes back out of the dock.
    private var undockedPet: NSPoint?
    /// Lean while dragging, in degrees, easing toward `tiltTarget`.
    private var tilt: CGFloat = 0
    private var tiltTarget: CGFloat = 0
    private var dragSpeed: CGFloat = 0
    private var lastDragSample: (x: CGFloat, time: CFTimeInterval)?
    /// Recent drag positions, for the release speed.
    private var dragSamples: [PetMotion.Sample] = []
    /// A thrown pet flies on after release; the drop is reported where it lands.
    private var fling: PetMotion.Fling?
    /// When the last click squash started.
    private var squashStartedAt: CFTimeInterval?
    /// Display and motion settings from the daemon.
    private var petOpacity: Double = 100
    private var playbackSpeed: Double = 1
    private var powerSaving = false
    private var lastTouch = CACurrentMediaTime()
    private var dragPhysics = true
    private var throwStrength = "standard"
    private(set) var lockPosition = false
    private(set) var shiftDrag = false
    private var slingshot = true
    private var dropGravity = false
    private var edgeProbe = true
    private var noMove = false
    private static let playbackSpeeds: [Double] = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]
    /// 省电模式: after this long without touching the pet, frames advance at half rate.
    private static let powerSavingIdle: CFTimeInterval = 30
    /// Right-click size choices, labelled by the 640 px source canvas at that
    /// scale like the settings page; and bubble text sizes.
    private static let sizeMenu: [(String, Double)] = [("320 px", 0.5), ("461 px", 0.72), ("544 px", 0.85), ("640 px", 1.0)]
    private static let bubbleSizeMenu: [(String, Double)] = [("80%", 0.8), ("100%", 1.0), ("150%", 1.5), ("200%", 2.0)]
    private static let dragSampleKeep: CFTimeInterval = 0.2
    private static let flingMaxTickMs: Int = 50
    private static let tiltEasing: CGFloat = 0.2
    /// The lean returns upright when the pointer pauses this long, in seconds.
    private static let tiltSettle: CFTimeInterval = 0.09
    private var snapshotSaved = false
    private var quitting = false
    /// "本次隐藏" hides the pet until relaunch.
    private var userHidden = false

    init(model: ClipPlayer,
         manifest: [String: Any],
         assetRoot: URL,
         layoutURL: URL,
         webuiURL: String,
         eventLogURL: URL?,
         snapshotURL: URL?) {
        self.model = model
        self.assetRoot = assetRoot
        self.parsedActionMenuGroups = Self.parseActionMenuGroups(manifest)
        self.parsedMoveClips = (manifest["moveClips"] as? [String: Any] ?? [:]).compactMapValues { value in
            guard let source = value as? [String: Any] else { return nil }
            return (stride: CGFloat(Self.doubleValue(source["stride"]) ?? 120),
                    curve: (source["curve"] as? [Any] ?? []).compactMap { Self.doubleValue($0) })
        }
        let maxFrameWidth = manifest["maxFrameWidth"] as? Int ?? 238
        let maxFrameHeight = manifest["maxFrameHeight"] as? Int ?? 260
        let maxClipWidth = manifest["maxClipWidth"] as? Int ?? maxFrameWidth
        self.maxFrameWidth = CGFloat(maxFrameWidth)
        self.maxFrameHeight = CGFloat(maxFrameHeight)
        self.maxClipWidth = CGFloat(maxClipWidth)
        self.pixelScale = CGFloat(Self.doubleValue(manifest["pixelScale"]) ?? 1)
        self.bubbleHeadroom = CGFloat(Self.doubleValue(manifest["bubbleHeadroom"]) ?? 52)
        let sheet = manifest["spritesheet"] as? [String: Any]
        frameCache = PetFrameCache(
            assetRoot: assetRoot,
            maxSourceDimension: max(maxFrameWidth, maxFrameHeight, maxClipWidth),
            sheetURL: (sheet?["file"] as? String).map { assetRoot.appendingPathComponent($0) },
            sheetCell: CGSize(width: Self.doubleValue(sheet?["cellWidth"]) ?? 0,
                              height: Self.doubleValue(sheet?["cellHeight"]) ?? 0)
        )
        self.layoutURL = layoutURL
        self.webuiURL = webuiURL
        self.eventLogURL = eventLogURL
        self.snapshotURL = snapshotURL

        let env = ProcessInfo.processInfo.environment
        let layout = PetLayout.load(from: layoutURL)
        if let raw = env["DAFEIYU_SCALE"], let value = Double(raw) {
            self.scale = Self.clampedScale(value)
        } else {
            self.scale = Self.clampedScale(layout.scale)
        }
        if let raw = env["DAFEIYU_BUBBLE_SCALE"], let value = Double(raw) {
            self.bubbleScale = Self.clampedBubbleScale(value)
        } else {
            self.bubbleScale = Self.clampedBubbleScale(layout.bubbleScale)
        }
        if let raw = env["DAFEIYU_REDUCED_MOTION"] {
            self.reducedMotion = raw == "1"
        } else {
            self.reducedMotion = layout.reducedMotion
        }
        self.activityLevel = env["DAFEIYU_ACTIVITY_LEVEL"] ?? "normal"
        self.soundEnabled = env["DAFEIYU_SOUND_ENABLED"] != "0"
        let configuredBubbleMode = env["DAFEIYU_BUBBLE_MODE"]
        self.bubbleMode = ["auto", "always", "hidden", "custom"].contains(configuredBubbleMode ?? "")
            ? configuredBubbleMode!
            : layout.bubbleMode
        self.bubbleStates = env["DAFEIYU_BUBBLE_STATES"]
            .map { $0.split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) } }
            ?? layout.bubbleStates
        self.lastTickMs = Self.nowMs()
        super.init()

        if !isHeadless() {
            buildWindow()
            restorePosition()
            startTimers()
            installWindowObservers()
        }
    }

    private func isHeadless() -> Bool {
        ProcessInfo.processInfo.arguments.contains("--headless")
    }

    // MARK: - Frames & geometry

    private var petWidth: CGFloat { maxFrameWidth * scale * pixelScale }
    private var petHeight: CGFloat { maxFrameHeight * scale * pixelScale }

    // MARK: - Speech bubble (dsh-pet style)

    private static let bubbleFill = hex("#F4F4F6").withAlphaComponent(0.97)
    private static let bubbleShadow = NSColor.black.withAlphaComponent(0.22)
    private static let bubbleText = hex("#26262B")
    private static let bubbleSubtext = hex("#7A7A84")
    private static let bubbleTail = (width: CGFloat(18), height: CGFloat(10))
    /// The top of every frame is transparent headroom above the character's
    /// head; the bubble overlaps it so the tail reaches the head.

    private var footerHeight: CGFloat { balanceSummary.isEmpty ? 0 : 20 * bubbleScale }

    /// Window room reserved for the bubble: the tallest it can get plus its tail.
    private var cardHeightPoints: CGFloat {
        let s = bubbleScale
        if tasks.count >= 2 {
            return (40 + CGFloat(taskRowCount) * 22 + Self.bubbleTail.height) * s + footerHeight
        }
        return max(64 * s + footerHeight, bubbleSize().height) + Self.bubbleTail.height * s
    }

    private var taskRowCount: Int { min(tasks.count, 3) + (tasks.count > 3 ? 1 : 0) }

    // Widest bubble; short lines shrink to fit their text.
    private var cardWidthPoints: CGFloat { 300 * bubbleScale }

    private var bubbleFontScale: CGFloat { CGFloat(bubbleScale) }

    private struct FontCacheKey: Hashable {
        let sizeHundredths: Int
        let weightRaw: Double
    }
    private var fontCache: [FontCacheKey: NSFont] = [:]

    private func bubbleFont(size: CGFloat, weight: NSFont.Weight) -> NSFont {
        let key = FontCacheKey(sizeHundredths: Int((size * 100).rounded()), weightRaw: Double(weight.rawValue))
        if let cached = fontCache[key] { return cached }

        let resolved = resolveBubbleFont(size: size, weight: weight)
        if fontCache.count >= 48 { fontCache.removeAll() }
        fontCache[key] = resolved
        return resolved
    }

    /// Rounded display font: 上首软糖体 when it is installed, else SF Rounded.
    private func resolveBubbleFont(size: CGFloat, weight: NSFont.Weight) -> NSFont {
        for family in ["上首软糖体", "ShangShouRuanTangTi"] {
            if let font = NSFontManager.shared.font(withFamily: family, traits: [], weight: 5, size: size) {
                return font
            }
        }
        let base = NSFont.systemFont(ofSize: size, weight: weight)
        if let rounded = base.fontDescriptor.withDesign(.rounded), let font = NSFont(descriptor: rounded, size: size) {
            return font
        }
        return base
    }

    private var bubbleTitleFont: NSFont { bubbleFont(size: 14 * bubbleFontScale, weight: .bold) }
    private var bubbleDetailFont: NSFont { bubbleFont(size: 10 * bubbleFontScale, weight: .medium) }
    private var bubbleFooterFont: NSFont { bubbleFont(size: 9 * bubbleFontScale, weight: .medium) }

    private func textWidth(_ text: String, font: NSFont) -> CGFloat {
        ceil((text as NSString).size(withAttributes: [.font: font]).width)
    }

    /// Single-status content; nil while the multi-task list is shown.
    private func bubbleContent() -> (title: String, detail: String)? {
        if tasks.count >= 2 { return nil }
        if let card = currentCard() { return (card.title, card.detail) }
        if !balanceSummary.isEmpty && bubbleMode == "always" { return ("大肥鱼陪你待命", "") }
        return nil
    }

    private struct BubbleLayoutKey: Equatable {
        let title: String
        let detail: String
        let footer: String
        let scale: Double
    }

    private struct SingleCardLayout {
        let size: NSSize
        let title: NSAttributedString
        let detail: NSAttributedString
        let titleHeight: CGFloat
        let detailHeight: CGFloat
    }

    private static let wrappedTextOptions: NSString.DrawingOptions = [.usesLineFragmentOrigin, .usesFontLeading]
    private var cachedBubbleLayout: (key: BubbleLayoutKey, layout: SingleCardLayout)?

    private func singleCardLayout(_ content: (title: String, detail: String)) -> SingleCardLayout {
        let key = BubbleLayoutKey(title: content.title, detail: content.detail, footer: balanceSummary, scale: bubbleScale)
        if let cached = cachedBubbleLayout, cached.key == key { return cached.layout }
        let s = bubbleScale
        let titleFont = bubbleTitleFont
        let detailFont = bubbleDetailFont
        let widest = max(
            textWidth(content.title, font: titleFont),
            content.detail.isEmpty ? 0 : textWidth(content.detail, font: detailFont),
            balanceSummary.isEmpty ? 0 : textWidth(balanceSummary, font: bubbleFooterFont)
        )
        let width = ceil(min(cardWidthPoints, max(110 * s, widest + 40 * s)))
        let textSize = NSSize(width: width - 32 * s, height: .greatestFiniteMagnitude)
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byWordWrapping
        paragraph.alignment = .center
        let title = NSAttributedString(string: content.title, attributes: [
            .font: titleFont, .foregroundColor: Self.bubbleText, .paragraphStyle: paragraph,
        ])
        let detail = NSAttributedString(string: content.detail, attributes: [
            .font: detailFont, .foregroundColor: Self.bubbleSubtext, .paragraphStyle: paragraph,
        ])
        let titleHeight = max(20 * s, ceil(title.boundingRect(with: textSize, options: Self.wrappedTextOptions).height))
        let detailHeight = content.detail.isEmpty ? 0 : max(16 * s, ceil(detail.boundingRect(with: textSize, options: Self.wrappedTextOptions).height))
        let height = (content.detail.isEmpty ? 44 : 60) * s + footerHeight
            + titleHeight - 20 * s + (content.detail.isEmpty ? 0 : detailHeight - 16 * s)
        let layout = SingleCardLayout(size: NSSize(width: width, height: ceil(height)),
                                      title: title, detail: detail, titleHeight: titleHeight, detailHeight: detailHeight)
        cachedBubbleLayout = (key, layout)
        return layout
    }

    private func bubbleSize() -> NSSize {
        let s = bubbleScale
        if tasks.count >= 2 {
            return NSSize(width: cardWidthPoints, height: (40 + CGFloat(taskRowCount) * 22) * s + footerHeight)
        }
        guard let content = bubbleContent() else { return .zero }
        return singleCardLayout(content).size
    }

    /// At the screen top a tall card slides down over the pet. Leave enough
    /// drawable room below it as well, without changing the pet's anchor.
    private func windowBottomInset(at y: CGFloat, screen: NSRect) -> CGFloat {
        let inset = 8 + PetGeometry.tiltAllowance(petSize: NSSize(width: petWidth, height: petHeight))
        guard dockEdge == nil, bubbleMode != "hidden" else { return inset }
        return max(inset, bubbleSize().height + Self.bubbleTail.height * bubbleScale + 14 - (screen.maxY - y))
    }

    private func windowSize(petY y: CGFloat? = nil, screen: NSRect? = nil) -> NSSize {
        // A hidden card must not keep the window as wide as a 420pt card:
        // at scale 0.55 that left roughly 385pt of mostly transparent window
        // around a ~219pt character (issue #92).
        let showsCard = bubbleMode != "hidden"
        let petArea = max(petWidth + 50, maxClipWidth * scale * pixelScale + 10)
        // A 14-degree lean needs more room above and below the anchor; reserve
        // it even while not dragging so the grab offsets never change.
        let tiltAllowance = PetGeometry.tiltAllowance(petSize: NSSize(width: petWidth, height: petHeight))
        var height = petHeight + (showsCard ? cardHeightPoints + 34 : 26) + tiltAllowance * 2
        height += windowBottomInset(at: y ?? petY, screen: screen ?? currentScreenFrame()) - (8 + tiltAllowance)
        if dockEdge != nil {
            // Leaning, the pet's outline is taller than upright. Reserve that
            // much room (plus a margin) or the docked head gets clipped.
            let turned = PetGeometry.dockedExtent(petSize: NSSize(width: petWidth, height: petHeight), engaged: dockEngaged)
            height = max(height, turned.height + 16)
        }
        return NSSize(
            width: ceil(showsCard ? max(petArea, cardWidthPoints + 28) : petArea),
            height: ceil(height)
        )
    }

    /// The window was sized for the current dock mode, keeping its origin.
    /// The caller repositions the window afterwards.
    private func applyWindowSize() {
        guard let panel = panel, let contentView = contentView else { return }
        let size = windowSize()
        guard panel.frame.size != size else { return }
        panel.setContentSize(size)
        contentView.frame = NSRect(origin: .zero, size: size)
    }

    func petRect() -> NSRect {
        let viewSize = contentView?.bounds.size ?? windowSize()
        // Derive both offsets from the anchor's real window-relative position,
        // like the Qt helper does. The bottom inset changes between docked
        // (vertically centred under the quarter turn) and undocked (8 pt), so
        // it must follow the window, not assume the undocked layout.
        let offsetX = min(max(petX - (panel?.frame.origin.x ?? 0), 0), viewSize.width - petWidth)
        let offsetY = min(max(petY - (panel?.frame.origin.y ?? 0), 0), viewSize.height - petHeight)
        return NSRect(x: offsetX, y: viewSize.height - petHeight - offsetY, width: petWidth, height: petHeight)
    }

    func bubbleRect() -> NSRect {
        let viewSize = contentView?.bounds.size ?? windowSize()
        let size = bubbleSize()
        let pet = petRect()
        let margin: CGFloat = 14
        let minX = margin
        let maxX = max(minX, viewSize.width - size.width - margin)
        let cardX = min(max(pet.midX - size.width / 2, minX), maxX)
        // Sit right above the head: the tail tip lands just inside the
        // frame's transparent headroom instead of floating far above it.
        let tailTip = pet.minY + bubbleHeadroom * scale * pixelScale
        var cardY = max(7, tailTip - Self.bubbleTail.height * bubbleScale - size.height)
        // The window may reach above the screen (see PetPanel); keep the
        // card readable by sliding it down over the head rather than off.
        if let panel = panel {
            let overflow = panel.frame.maxY - currentScreenFrame().maxY
            if overflow > 0 { cardY = max(cardY, overflow + 7) }
        }
        return NSRect(x: cardX, y: cardY, width: size.width, height: size.height)
    }

    private func screenContaining(_ point: NSPoint) -> NSScreen? {
        NSScreen.screens.first { $0.frame.contains(point) }
    }

    func moveToPet(_ x: CGFloat, _ y: CGFloat) {
        guard let panel = panel else { return }
        if dockEdge != nil {
            placeDocked()
            syncPresentation()
            return
        }
        let geometry = screenContaining(NSPoint(x: x + petWidth / 2, y: y + petHeight / 2))?.visibleFrame
            ?? panel.screen?.visibleFrame ?? NSScreen.main?.visibleFrame
            ?? NSRect(origin: .zero, size: windowSize())
        let position = PetGeometry.clamp(NSPoint(x: x, y: y), petSize: NSSize(width: petWidth, height: petHeight), screen: geometry)
        let size = windowSize(petY: position.y, screen: geometry)
        if !dragging, panel.frame.size != size {
            panel.setContentSize(size)
            contentView?.frame = NSRect(origin: .zero, size: size)
        }
        let minX = geometry.minX - (size.width - petWidth * 0.35)
        let maxX = geometry.maxX - petWidth * 0.35
        let centerOffsetX = (size.width - petWidth) / 2
        let windowX = min(max(position.x - centerOffsetX, minX), maxX)
        let offsetX = min(max(position.x - windowX, 0), size.width - petWidth)
        self.petX = windowX + offsetX

        let windowY = position.y - windowBottomInset(at: position.y, screen: geometry)
        // petY is the pet's screen-bottom anchor; the extra allowance lives
        // below it so a tilted pet never leaves the window.
        self.petY = position.y

        panel.setFrameOrigin(NSPoint(x: windowX, y: windowY))
        syncPresentation()
    }

    private func restorePosition() {
        let layout = PetLayout.load(from: layoutURL)
        // Both helpers share the layout file; a Qt layout stores top-left y
        // and is flipped by the primary display height. The primary display
        // anchors AppKit's global coordinate space, so use its height rather
        // than whichever screen currently has focus.
        let screenHeight = Double(NSScreen.screens.first?.frame.height ?? NSScreen.main?.frame.height ?? 982)
        if let pet = layout.petPosition(petHeight: Double(petHeight), screenHeight: screenHeight) {
            moveToPet(CGFloat(pet.x), CGFloat(pet.y))
        } else {
            let geometry = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1512, height: 982)
            moveToPet(geometry.maxX - petWidth - 24, geometry.minY + 24)
        }
        saveLayout()
    }

    func saveLayout() {
        guard let panel = panel else { return }
        let origin = panel.frame.origin
        var layout = PetLayout()
        layout.x = Int(origin.x.rounded())
        layout.y = Int(origin.y.rounded())
        // A docked pet is remembered where it comes back out.
        let pet = dockEdge != nil ? (undockedPet ?? NSPoint(x: petX, y: petY)) : NSPoint(x: petX, y: petY)
        layout.petX = Int(pet.x.rounded())
        layout.petY = Int(pet.y.rounded())
        layout.scale = scale
        layout.bubbleScale = bubbleScale
        layout.reducedMotion = reducedMotion
        layout.bubbleMode = bubbleMode
        layout.bubbleStates = bubbleStates
        layout.save(to: layoutURL)
    }

    private func refreshBubbleLayout() {
        guard !dragging, let panel = panel, panel.frame.size != windowSize() else { return }
        resizeAndReposition()
    }

    func resizeAndReposition() {
        guard !dragging, let panel = panel, let contentView = contentView else { return }
        let size = windowSize()
        let origin = panel.frame.origin
        panel.setContentSize(size)
        panel.setFrameOrigin(origin)
        contentView.frame = NSRect(origin: .zero, size: size)
        moveToPet(petX, petY)
    }

    // MARK: - Window

    private func buildWindow() {
        let size = windowSize()
        let panel = PetPanel(
            contentRect: NSRect(x: 100, y: 100, width: size.width, height: size.height),
            styleMask: .borderless,
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.colorSpace = .sRGB
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = false
        panel.acceptsMouseMovedEvents = true
        panel.isMovableByWindowBackground = false
        panel.title = "大肥鱼"

        let view = PetView(frame: NSRect(x: 0, y: 0, width: size.width, height: size.height))
        view.controller = self
        panel.contentView = view
        self.panel = panel
        self.contentView = view
    }

    func show() {
        guard !isHeadless(), !userHidden, !screenInactive, !quitting else { return }
        startTimers()
        keepFront()
        updateClickThrough(force: true)
    }

    @objc private func screenParametersChanged() {
        moveToPet(petX, petY)
    }

    @objc private func backingPropertiesChanged() {
        syncPresentation(forceBubble: true)
    }

    private func installWindowObservers() {
        NotificationCenter.default.addObserver(self, selector: #selector(screenParametersChanged),
                                               name: NSApplication.didChangeScreenParametersNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(backingPropertiesChanged),
                                               name: NSWindow.didChangeBackingPropertiesNotification, object: panel)
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.didActivateApplicationNotification] {
            workspaceObservers.append(workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                self?.keepFront()
            })
        }
        let activityEvents: [(Notification.Name, InactiveReason, Bool)] = [
            (NSWorkspace.screensDidSleepNotification, .sleeping, true),
            (NSWorkspace.screensDidWakeNotification, .sleeping, false),
            (NSWorkspace.sessionDidResignActiveNotification, .inactiveSession, true),
            (NSWorkspace.sessionDidBecomeActiveNotification, .inactiveSession, false),
        ]
        for (name, reason, inactive) in activityEvents {
            workspaceObservers.append(workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                self?.setInactive(reason, inactive)
            })
        }
        let distributed = DistributedNotificationCenter.default()
        for (name, inactive) in [("com.apple.screenIsLocked", true), ("com.apple.screenIsUnlocked", false)] {
            screenLockObservers.append(distributed.addObserver(forName: Notification.Name(name), object: nil,
                                                               queue: .main) { [weak self] _ in
                self?.setInactive(.locked, inactive)
            })
        }
    }

    private func setInactive(_ reason: InactiveReason, _ inactive: Bool) {
        if inactive { inactiveReasons.insert(reason) } else { inactiveReasons.remove(reason) }
        let next = !inactiveReasons.isEmpty
        guard screenInactive != next else { return }
        screenInactive = next
        if next {
            stopTimers()
        } else if !userHidden && !quitting {
            lastTickMs = Self.nowMs()
            tick() // Expire stale bubbles before repainting after unlock.
            syncPresentation(forceBubble: true)
            show()
        }
    }

    // MARK: - Timers

    private var isAnimatingMotion: Bool {
        fling != nil || walk != nil || squashStartedAt != nil || fadeFromFrame != nil
            || tilt != 0 || tiltTarget != 0 || dragging
    }

    private var isClipAdvancing: Bool {
        !reducedMotion && (dockEdge == nil || dockEngaged) && !model.held && !model.activeClip.frames.isEmpty
    }

    private var savingPower: Bool {
        powerSaving && !dragging && fling == nil && squashStartedAt == nil
            && CACurrentMediaTime() - lastTouch > Self.powerSavingIdle
    }

    private func syncAnimTimer(resetClock: Bool = false) {
        guard panel != nil, !userHidden, !screenInactive, !quitting else { return }
        if resetClock || animationCadence == nil || animationCadence == .deadlines {
            lastTickMs = Self.nowMs()
        }
        let next: AnimationCadence?
        if isAnimatingMotion {
            next = .motion
        } else if isClipAdvancing {
            let clip = model.activeClip
            let stepMs = Double(clip.frameMs) * (savingPower ? 2 : 1)
            let remaining = (stepMs - Double(model.frameElapsedMs) - frameTimeRemainder) / playbackSpeed
            next = .clip(nextFrameAt: lastTickMs + Int(ceil(remaining)))
        } else if overlayDeadlineMs != nil || statusDeadlineMs != nil {
            next = .deadlines
        } else {
            next = nil
        }
        guard next != animationCadence || (next != nil && animTimer == nil) else { return }
        animTimer?.invalidate()
        animTimer = nil
        animationCadence = next
        guard let next = next else { return }

        let interval: TimeInterval
        let tolerance: TimeInterval
        let repeats: Bool
        switch next {
        case .motion:
            (interval, tolerance, repeats) = (0.016, 0.002, true)
        case .deadlines:
            (interval, tolerance, repeats) = (0.05, 0.01, true)
        case let .clip(nextFrameAt):
            interval = Double(max(1, nextFrameAt - Self.nowMs())) / 1000
            tolerance = min(0.004, interval * 0.1)
            repeats = false
        }
        let timer = Timer(timeInterval: interval, repeats: repeats) { [weak self] _ in
            if !repeats { self?.animTimer = nil }
            self?.tick()
        }
        timer.tolerance = tolerance
        RunLoop.main.add(timer, forMode: .default)
        animTimer = timer
    }

    private func startTimers() {
        guard !userHidden, !screenInactive, !quitting else { return }
        syncAnimTimer()
        if keepFrontTimer == nil {
            keepFrontTimer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
                self?.keepFront()
            }
            keepFrontTimer?.tolerance = 2
        }
        if clickThroughTimer == nil {
            clickThroughTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
                self?.updateClickThrough()
            }
            clickThroughTimer?.tolerance = 0.05
            let mask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged, .rightMouseDragged,
                                               .otherMouseDragged, .leftMouseUp, .rightMouseUp]
            globalMouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] _ in
                self?.updateClickThrough()
            }
            localMouseMonitor = NSEvent.addLocalMonitorForEvents(matching: mask) { [weak self] event in
                self?.updateClickThrough()
                return event
            }
        }
    }

    private func stopTimers() {
        animTimer?.invalidate()
        animTimer = nil
        animationCadence = nil
        keepFrontTimer?.invalidate()
        keepFrontTimer = nil
        clickThroughTimer?.invalidate()
        clickThroughTimer = nil
        if let monitor = globalMouseMonitor { NSEvent.removeMonitor(monitor) }
        if let monitor = localMouseMonitor { NSEvent.removeMonitor(monitor) }
        globalMouseMonitor = nil
        localMouseMonitor = nil
        lastClickThroughState = nil
        frameCache.cancelPrefetch()
        prefetchContext = nil
    }

    /// AppKit routes a click to this panel before it ever reaches the view
    /// hierarchy, so `hitTest` alone cannot pass a click to the app below.
    /// Toggle `ignoresMouseEvents` instead, based on the real pointer position
    /// (issue #92). Drags and the context menu keep the panel interactive.
    private func updateClickThrough(force: Bool = false) {
        guard let panel = panel, let contentView = contentView else { return }
        guard !quitting, !userHidden, !screenInactive, panel.isVisible, !dragging, !menuOpen else {
            setClickThrough(false)
            lastClickThroughState = nil
            return
        }
        // If a forced refresh happens during a press, recompute on release.
        if force { lastClickThroughState = nil }
        // Never flip the window between mouse-down and mouse-up: a click that
        // started on the app below must not lose its mouse-up to this panel.
        guard NSEvent.pressedMouseButtons == 0 else { return }
        let mouse = NSEvent.mouseLocation
        let bubble = lastBubbleRenderKey?.rect
        let current = ClickThroughState(mouse: mouse, panelFrame: panel.frame, petX: petX, petY: petY,
                                        bubbleRect: bubble, dockEdge: dockEdge)
        if !force && lastClickThroughState == current { return }
        lastClickThroughState = current

        let windowPoint = panel.convertPoint(fromScreen: mouse)
        let viewPoint = contentView.convert(windowPoint, from: nil)
        setClickThrough(!PetGeometry.isInteractive(viewPoint, pet: petRect(), bubble: bubble))
    }

    private func setClickThrough(_ enabled: Bool) {
        guard let panel = panel, panel.ignoresMouseEvents != enabled else { return }
        panel.ignoresMouseEvents = enabled
    }

    private func keepFront() {
        guard let panel = panel, !quitting, !userHidden, !screenInactive else { return }
        let behavior: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        if panel.level != .floating { panel.level = .floating }
        if panel.collectionBehavior != behavior { panel.collectionBehavior = behavior }
        panel.orderFrontRegardless()
    }

    private func tick() {
        let now = Self.nowMs()
        let elapsed = max(0, now - lastTickMs)
        lastTickMs = now
        let previousIndex = model.frameIndex
        let wasHeld = model.held
        let previousTilt = tilt
        let wasFading = fadeFromFrame != nil
        let hadMotion = isAnimatingMotion
        if isClipAdvancing {
            let frameTime = Double(elapsed) * playbackSpeed + frameTimeRemainder
            let wholeMs = Int(frameTime)
            frameTimeRemainder = frameTime - Double(wholeMs)
            if let ended = model.advance(elapsedMs: wholeMs) { report("pass", ["clip": ended]) }
        }
        var moving = false
        if hadMotion {
            easeTilt()
            if wasFading && CACurrentMediaTime() - fadeStarted >= fadeDuration { fadeFromFrame = nil }
            moving = advanceFling(elapsedMs: elapsed) || advanceWalk(elapsedMs: elapsed) || squashActive()
        }
        var expired = false
        if let deadline = overlayDeadlineMs, now >= deadline {
            clearOverlay()
            expired = true
        }
        if let deadline = statusDeadlineMs, now >= deadline {
            statusDeadlineMs = nil
            statusMessage = "" // Keep the status state (including the SAY gate), but do not revive its expired card.
            expired = true
        }
        if expired {
            refreshBubbleLayout()
            syncBubbleView()
            updateClickThrough()
        }
        if model.frameIndex != previousIndex || model.held != wasHeld
            || tilt != previousTilt || wasFading || moving {
            syncPetLayer()
        }
        syncAnimTimer()
    }

    /// Move a thrown pet one tick; report the drop once it lands.
    private func advanceFling(elapsedMs: Int) -> Bool {
        guard let current = fling else { return false }
        // A stalled timer must not jump the pet across the screen.
        let seconds = CGFloat(min(elapsedMs, Self.flingMaxTickMs)) / 1000
        let bounds = PetMotion.flingBounds(petSize: CGSize(width: petWidth, height: petHeight), screen: currentScreenFrame())
        if let next = PetMotion.step(current, seconds: seconds, bounds: bounds) {
            fling = next
            moveToPet(next.position.x, next.position.y)
        } else {
            landFling()
        }
        return true
    }

    private func landFling() {
        fling = nil
        reportDrop()
        saveLayout()
        updateClickThrough(force: true)
        syncAnimTimer()
    }

    /// Catching a thrown pet lands it where it is.
    func catchFling() {
        if fling != nil { landFling() }
    }

    private func squashActive() -> Bool {
        guard let started = squashStartedAt else { return false }
        if PetMotion.squash(elapsedMs: (CACurrentMediaTime() - started) * 1000) == nil {
            squashStartedAt = nil
        }
        // One more repaint after it ends puts the pet back to full size.
        return true
    }

    /// Switch to the clip the daemon chose.
    private func play(_ message: [String: Any]) {
        guard let clip = Self.stringValue(message["clip"]) else { return }
        // Any other clip ends a walk where it is.
        if let current = walk, current.clip != clip { endWalk(report: false) }
        let previousFrame = model.frame
        let previousClip = model.activeClipName
        // Reduced motion never advances frames, so a one-shot success/error
        // clip would freeze on its first frame; rest on the end pose instead.
        guard model.play(clip, loop: message["loop"] as? Bool, settleLastFrame: reducedMotion) else { return }
        if dragging || clip.hasPrefix("dragging") {
            fadeFromFrame = nil
        } else {
            syncFrameTransition(previousFrame: previousFrame, previousClip: previousClip)
        }
        frameTimeRemainder = 0
        syncAnimTimer(resetClock: true)
    }

    private func easeTilt() {
        if !dragging || reducedMotion {
            tiltTarget = 0
        } else if let sample = lastDragSample, CACurrentMediaTime() - sample.time > Self.tiltSettle {
            tiltTarget = 0
            dragSpeed = 0
        }
        tilt += (tiltTarget - tilt) * Self.tiltEasing
        if abs(tilt) < 0.05 && tiltTarget == 0 { tilt = 0 }
    }

    /// Dock on a screen side, or come back out (nil).
    private func setDock(_ edge: String?, engaged: Bool = false) {
        let next = edge == "left" || edge == "right" ? edge : nil
        let nextEngaged = engaged && next != nil
        guard next != dockEdge else {
            if nextEngaged != dockEngaged {
                // Stand upright after a click, or lean back in.
                dockEngaged = nextEngaged
                fadeFromFrame = nil
                placeDocked()
                saveLayout()
                syncPresentation()
            }
            return
        }
        dockEngaged = nextEngaged
        if let next = next {
            let screen = currentScreenFrame()
            // Coming out, the pet stands fully on screen by the same side.
            undockedPet = NSPoint(
                x: next == "left" ? screen.minX + 8 : screen.maxX - petWidth - 8,
                y: min(max(petY, screen.minY), screen.maxY - petHeight)
            )
            dockEdge = next
            fadeFromFrame = nil
            clearOverlay()
            placeDocked()
        } else {
            dockEdge = nil
            if dragging {
                // The daemon sends DOCK null as soon as a docked pet is
                // grabbed. Moving or resizing the window now would break the
                // grab offset under the pointer; endDrag() restores the
                // normal window frame around the same anchor.
                undockedPet = nil
            } else {
                // A plain click still brings the pet back to the resting spot
                // it was docked from, next to the same screen side.
                applyWindowSize()
                if let point = undockedPet {
                    moveToPet(point.x, point.y)
                } else {
                    moveToPet(petX, petY)
                }
                undockedPet = nil
            }
        }
        saveLayout()
        syncPresentation()
    }

    private func currentScreen() -> NSScreen? {
        screenContaining(NSPoint(x: petX + petWidth / 2, y: petY + petHeight / 2))
            ?? panel?.screen ?? NSScreen.main
    }

    private func currentScreenFrame() -> NSRect {
        currentScreen()?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1512, height: 982)
    }

    /// Physical display bounds, as opposed to the usable area left by the Dock
    /// and menu bar. Docking belongs to the real screen edge.
    private func currentScreenBounds() -> NSRect {
        currentScreen()?.frame ?? NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1512, height: 982)
    }

    /// Which sides of the current screen are real display edges, not seams to
    /// a neighbouring display: a pet dropped against a seam must not dock.
    private func currentOuterEdges() -> (left: Bool, right: Bool) {
        guard let screen = currentScreen() else { return (left: true, right: true) }
        return PetGeometry.outerEdges(of: screen.frame, among: NSScreen.screens.map { $0.frame })
    }

    /// Put the docked pet half behind its screen side; the window may hang
    /// off the screen.
    private func placeDocked() {
        guard let panel = panel, let edge = dockEdge else { return }
        // A quarter turn needs `petWidth` points of vertical room; grow the
        // window first so the rotated pet can be centred without clipping.
        applyWindowSize()
        let size = windowSize()
        // Dock against the physical display edge; the visible frame decides
        // where the pet rests when it comes back out (inside a visible Dock).
        let screen = currentScreenBounds()
        petX = PetGeometry.dockedX(edge: edge, petSize: NSSize(width: petWidth, height: petHeight), screen: screen, engaged: dockEngaged)
        let windowX = petX - (size.width - petWidth) / 2
        // petRect() is vertically centred in the docked window, so the pet's
        // bottom sits this far above the frame origin. petY itself does not
        // change while docking, so the pet keeps its screen centre.
        let petBottomInset = (size.height - petHeight) / 2
        panel.setFrameOrigin(NSPoint(x: windowX, y: petY - petBottomInset))
    }

    /// Tell the daemon about input; it answers with clips and lines.
    private func report(_ kind: String, _ payload: [String: Any]) {
        var message: [String: Any] = ["protocolVersion": 1, "kind": kind, "timestamp": Self.epochMs()]
        message.merge(payload) { _, new in new }
        ProtocolIO.shared.write(message)
    }

    private func syncFrameTransition(previousFrame: String, previousClip: String) {
        let currentFrame = model.frame
        guard currentFrame != previousFrame else { return }
        guard previousClip != model.activeClipName else { return }
        if let duration = ClipPlayer.crossfadeDuration(previousClip: previousClip, currentClip: model.activeClipName) {
            fadeFromFrame = previousFrame
            fadeStarted = CACurrentMediaTime()
            fadeDuration = duration
        } else {
            fadeFromFrame = nil
        }
    }

    // MARK: - Interaction

    func beginDrag() {
        guard !dragging else { return }
        endWalk(report: false)
        dragging = true
        // The drag must keep receiving mouseDragged even when the pointer
        // leaves the character rectangle.
        setClickThrough(false)
        lastClickThroughState = nil
        fadeFromFrame = nil
        // Remember where the pet sits inside the window when the drag starts.
        // During the drag the window moves directly; without re-anchoring the
        // pet it would slide inside the window at the same rate and stay
        // frozen on screen while the bubble moves — a visible desync.
        let rect = petRect()
        dragPetOffsetX = rect.minX
        dragPetOffsetY = rect.minY
        dragSpeed = 0
        lastDragSample = nil
        dragSamples = []
        report("input", ["type": "drag-start"])
        syncPresentation()
    }

    func updateDrag() {
        guard let panel = panel else { return }
        let viewSize = contentView?.bounds.size ?? windowSize()
        // Re-anchor the pet to the window's current origin using the offsets
        // captured at drag start, so the character and the bubble move as one.
        petX = panel.frame.origin.x + dragPetOffsetX
        petY = panel.frame.origin.y + (viewSize.height - dragPetOffsetY - petHeight)
        let now = CACurrentMediaTime()
        if let sample = lastDragSample, now > sample.time {
            let speed = (petX - sample.x) / CGFloat(now - sample.time)
            dragSpeed = dragSpeed * 0.6 + speed * 0.4
            tiltTarget = PetGeometry.tilt(forSpeed: dragSpeed)
        }
        lastDragSample = (petX, now)
        dragSamples = dragSamples.filter { now - $0.time <= Self.dragSampleKeep }
            + [PetMotion.Sample(point: CGPoint(x: petX, y: petY), time: now)]
        syncPresentation()
    }

    func endDrag() {
        guard dragging else { return }
        let cap = PetMotion.throwStrengthCaps[throwStrength] ?? PetMotion.flingMaxSpeed
        let fired = aiming
        let velocity = fired
            ? PetMotion.slingshotLaunch(slingshotPull, scale: CGFloat(scale), cap: cap)
            : dragPhysics && !reducedMotion
                ? PetMotion.flingVelocity(dragSamples, now: CACurrentMediaTime(), maxSpeed: cap)
                : nil
        slingshotCursor = nil
        slingshotPull = .zero
        dragSamples = []
        fadeFromFrame = nil
        dragging = false
        lastDragSample = nil
        // A pet dragged off a dock was living in the taller docked window;
        // restore the normal frame around the same screen anchor before the
        // drop is measured.
        if let panel = panel, panel.frame.size != windowSize() {
            resizeAndReposition()
        }
        if let velocity = velocity {
            fling = PetMotion.Fling(position: CGPoint(x: petX, y: petY), velocity: velocity)
            syncPresentation()
            return
        }
        if dropGravity && !reducedMotion && !fired {
            // 静止放手下落: fall to the floor without bouncing.
            fling = PetMotion.Fling(position: CGPoint(x: petX, y: petY), velocity: .zero, bouncy: false)
            syncPresentation()
            return
        }
        reportDrop()
        saveLayout()
        syncPresentation()
    }

    /// Report a drop by a screen side; the daemon decides whether to dock.
    private func reportDrop() {
        var drop: [String: Any] = ["type": "drag-end"]
        let pet = NSRect(x: petX, y: petY, width: petWidth, height: petHeight)
        if let edge = PetGeometry.dockEdge(pet: pet, screen: currentScreenBounds(), outerEdges: currentOuterEdges()) {
            drop["edge"] = edge
        }
        report("input", drop)
    }

    /// Report which part of the pet was clicked; the daemon reacts.
    func handleClick(at point: NSPoint, clickCount: Int) {
        // Every click reacts on its own, including the second of a quick
        // pair, as in dsh-pet-indesktop.
        let rect = petRect()
        let relativeX = max(0, point.x - rect.minX)
        let relativeY = max(0, point.y - rect.minY)
        let region: String
        if relativeY < rect.height * 0.45 {
            region = "head_pat"
        } else if relativeX > rect.width * 0.72 {
            region = "tail"
        } else {
            region = "poke"
        }
        if !reducedMotion { squashStartedAt = CACurrentMediaTime() }
        report("input", ["type": "click", "region": region])
        syncAnimTimer()
    }

    /// Show a line; ordinary chatter waits for an idle pet.
    private func say(_ message: [String: Any]) {
        let text = String((message["message"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        guard !text.isEmpty, !dragging else { return }
        guard message["urgent"] as? Bool == true || statusState == "IDLE" else { return }
        let ttl = max(1500, min(15000, (message["ttlMs"] as? Int) ?? 6000))
        showOverlay(text, statusDetail, statusState, ttl)
        resizeAndReposition()
        contentView?.needsDisplay = true
    }

    @objc private func playAction(_ sender: NSMenuItem) {
        guard let entry = sender.representedObject as? [String], entry.count == 2, !dragging else { return }
        report("input", ["type": "action", "clip": entry[0], "line": entry[1]])
    }

    private static func parseActionMenuGroups(_ manifest: [String: Any]) -> [ActionGroup] {
        let groups = (manifest["actionMenu"] as? [[String: Any]] ?? []).compactMap { group -> (label: String, items: [(label: String, clip: String, line: String)])? in
            let items = (group["items"] as? [[String]] ?? []).compactMap { item -> (label: String, clip: String, line: String)? in
                item.count == 3 ? (label: item[0], clip: item[1], line: item[2]) : nil
            }
            return items.isEmpty ? nil : (label: group["label"] as? String ?? "", items: items)
        }
        return groups.isEmpty ? [(label: "", items: Self.actionMenu)] : groups
    }

    @objc private func changeCharacter(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        reportSettings(["character": id])
    }

    @objc private func openSettings(_ sender: Any?) {
        reportSettings(["request": "settings"])
    }

    @objc private func requestWhisper(_ sender: Any?) {
        reportSettings(["request": "whisper"])
    }

    @objc private func changeWhisperLevel(_ sender: NSMenuItem) {
        guard let level = sender.representedObject as? String else { return }
        whisperLevel = level
        reportSettings(["whisperLevel": level])
    }

    func showMenu(with event: NSEvent) {
        guard let contentView = contentView else { return }
        let menu = NSMenu(title: "大肥鱼")

        let sizeMenu = NSMenu(title: "大小")
        for (label, value) in Self.sizeMenu {
            let item = NSMenuItem(title: label, action: #selector(changeSize(_:)), keyEquivalent: "")
            item.target = self
            item.tag = Int((value * 100).rounded())
            item.state = abs(scale - value) < 0.05 ? .on : .off
            sizeMenu.addItem(item)
        }
        let sizeItem = NSMenuItem(title: "大小", action: nil, keyEquivalent: "")
        sizeItem.submenu = sizeMenu
        menu.addItem(sizeItem)

        let bubbleMenu = NSMenu(title: "气泡文字大小")
        for (label, value) in Self.bubbleSizeMenu {
            let item = NSMenuItem(title: label, action: #selector(changeBubbleScale(_:)), keyEquivalent: "")
            item.target = self
            item.tag = Int((value * 100).rounded())
            item.state = abs(bubbleScale - value) < 0.05 ? .on : .off
            bubbleMenu.addItem(item)
        }
        let bubbleItem = NSMenuItem(title: "气泡文字大小", action: nil, keyEquivalent: "")
        bubbleItem.submenu = bubbleMenu
        menu.addItem(bubbleItem)

        let actionMenu = NSMenu(title: "动作")
        for group in parsedActionMenuGroups {
            let target: NSMenu
            if group.label.isEmpty {
                target = actionMenu
            } else {
                target = NSMenu(title: group.label)
                let groupItem = NSMenuItem(title: group.label, action: nil, keyEquivalent: "")
                groupItem.submenu = target
                actionMenu.addItem(groupItem)
            }
            for entry in group.items where model.clips[entry.clip] != nil {
                let item = NSMenuItem(title: entry.label, action: #selector(playAction(_:)), keyEquivalent: "")
                item.target = self
                item.representedObject = [entry.clip, entry.line]
                target.addItem(item)
            }
        }
        let actionItem = NSMenuItem(title: "动作", action: nil, keyEquivalent: "")
        actionItem.submenu = actionMenu
        menu.addItem(actionItem)

        if characters.count > 1 {
            let characterMenu = NSMenu(title: "形象")
            for entry in characters {
                let item = NSMenuItem(title: entry.name, action: #selector(changeCharacter(_:)), keyEquivalent: "")
                item.target = self
                item.representedObject = entry.id
                item.state = entry.id == character ? .on : .off
                characterMenu.addItem(item)
            }
            let characterItem = NSMenuItem(title: "形象", action: nil, keyEquivalent: "")
            characterItem.submenu = characterMenu
            menu.addItem(characterItem)
        }

        // Only the shared daemon answers chatter requests.
        if !whisperLevel.isEmpty {
            let sayItem = NSMenuItem(title: "说句话", action: #selector(requestWhisper(_:)), keyEquivalent: "")
            sayItem.target = self
            menu.addItem(sayItem)
            let whisperMenu = NSMenu(title: "碎碎念")
            for entry in Self.whisperMenu {
                let item = NSMenuItem(title: entry.label, action: #selector(changeWhisperLevel(_:)), keyEquivalent: "")
                item.target = self
                item.representedObject = entry.level
                item.state = entry.level == whisperLevel ? .on : .off
                whisperMenu.addItem(item)
            }
            let whisperItem = NSMenuItem(title: "碎碎念", action: nil, keyEquivalent: "")
            whisperItem.submenu = whisperMenu
            menu.addItem(whisperItem)
        }

        let reduced = NSMenuItem(title: "减少动态", action: #selector(toggleReducedMotion(_:)), keyEquivalent: "")
        reduced.target = self
        reduced.state = reducedMotion ? .on : .off
        menu.addItem(reduced)

        // Only the shared daemon answers this request.
        if !whisperLevel.isEmpty && TaskCard.canDismissErrors(statusState: statusState, tasks: tasks) {
            let dismiss = NSMenuItem(title: "忽略出错提醒", action: #selector(dismissErrors(_:)), keyEquivalent: "")
            dismiss.target = self
            menu.addItem(dismiss)
        }

        if !webuiURL.isEmpty && !openLabel.isEmpty {
            let openWeb = NSMenuItem(title: openLabel, action: #selector(openWebUI(_:)), keyEquivalent: "")
            openWeb.target = self
            menu.addItem(openWeb)
        }

        // Only the shared daemon serves the settings page.
        if !whisperLevel.isEmpty {
            let settingsItem = NSMenuItem(title: "设置…", action: #selector(openSettings(_:)), keyEquivalent: "")
            settingsItem.target = self
            menu.addItem(settingsItem)
        }

        let accessibility = NSMenuItem(title: "辅助功能权限…", action: #selector(accessibilityPermission(_:)), keyEquivalent: "")
        accessibility.target = self
        menu.addItem(accessibility)

        menu.addItem(.separator())

        let hide = NSMenuItem(title: "本次隐藏", action: #selector(hidePet(_:)), keyEquivalent: "")
        hide.target = self
        menu.addItem(hide)

        let quit = NSMenuItem(title: "本次关闭", action: #selector(quitFromMenu(_:)), keyEquivalent: "")
        quit.target = self
        menu.addItem(quit)

        menuOpen = true
        defer {
            menuOpen = false
            updateClickThrough(force: true)
        }
        NSMenu.popUpContextMenu(menu, with: event, for: contentView)
    }

    @objc private func changeSize(_ sender: NSMenuItem) {
        scale = Self.clampedScale(Double(sender.tag) / 100.0)
        resizeAndReposition()
        saveLayout()
        reportSettings(["scale": scale])
    }

    @objc private func changeBubbleScale(_ sender: NSMenuItem) {
        bubbleScale = Self.clampedBubbleScale(Double(sender.tag) / 100.0)
        resizeAndReposition()
        saveLayout()
        reportSettings(["bubbleScale": bubbleScale])
    }

    private func setReducedMotion(_ enabled: Bool) {
        reducedMotion = enabled
        if enabled { fadeFromFrame = nil }
        syncAnimTimer(resetClock: true)
    }

    @objc private func toggleReducedMotion(_ sender: NSMenuItem) {
        setReducedMotion(sender.state == .off)
        saveLayout()
        reportSettings(["reducedMotion": reducedMotion])
        syncPresentation()
    }

    @objc private func dismissErrors(_ sender: Any?) {
        reportSettings(["request": "dismiss-errors"])
    }

    @objc private func openWebUI(_ sender: Any?) {
        if let url = URL(string: webuiURL), NSWorkspace.shared.open(url) {
            return
        }
        FileHandle.standardError.write(Data("Unable to open the configured DSH client\n".utf8))
        showOverlay("无法打开 DSH", "请确认 DSH 已安装、打开地址设置正确", "ERROR", 4000)
        refreshBubbleLayout()
        syncPresentation()
    }

    @objc private func accessibilityPermission(_ sender: Any?) {
        Permissions.requestAccessibility()
    }

    @objc private func hidePet(_ sender: Any?) {
        userHidden = true
        stopTimers()
        panel?.orderOut(nil)
        reportSettings(["hidden": true])
    }

    @objc private func quitFromMenu(_ sender: Any?) {
        quit(reason: "user")
    }

    // MARK: - Protocol

    func apply(_ message: [String: Any]) {
        logEvent(message)
        guard let kind = message["kind"] as? String else { return }
        switch kind {
        case "shutdown":
            quit(reason: "host")
        case "state":
            handleState(message)
        case "pulse":
            handlePulse(message)
        case "task":
            handleTask(message)
        case "tasks":
            tasks = (message["tasks"] as? [[String: Any]]) ?? []
            resizeAndReposition()
        case "config":
            applyConfig(message)
        case "say":
            say(message)
        case "play":
            play(message)
        case "walk":
            startWalk(message["clip"] as? String)
        case "dock":
            setDock(message["edge"] as? String, engaged: message["engaged"] as? Bool == true)
        case "balance":
            balanceSummary = String((message["summary"] as? String ?? "").prefix(200))
            resizeAndReposition()
        default:
            break
        }
        // A pulse updates its underlying status and overlay together; only
        // resize after the whole message, never for the intermediate status.
        refreshBubbleLayout()
        syncPresentation()
        maybeSaveSnapshot()
    }

    // State and pulse set the bubble text and alerts; the daemon sends the
    // clip separately.
    private func handleState(_ message: [String: Any]) {
        let state = Self.stringValue(message["state"]) ?? "IDLE"
        let previousState = statusState
        displayState = state
        // A turn that ends waiting or failing deserves the same system alert
        // as a completion pulse; the pet may be hidden behind other windows.
        if state != previousState && (state == "WAITING" || state == "ERROR") {
            notifyAlert(state, detail: Self.stringValue(message["detail"]))
        }
        clearOverlay()
        showStatus(
            Self.stringValue(message["message"]) ?? Self.labels[state] ?? state,
            Self.stringValue(message["detail"]) ?? "",
            state,
            Self.persistentStates.contains(state) ? nil : 4200
        )
    }

    static func shouldNotifyPulse(_ message: [String: Any]) -> Bool {
        let state = Self.stringValue(message["state"]) ?? "IDLE"
        if state == "SUCCESS" { return true }
        guard state == "ERROR" else { return false }
        // Single-tool failures (e.g. PostToolUseFailure / tool/result error)
        // flash a brief pet overlay while the turn keeps running; only
        // whole-turn failures (handleState ERROR) or non-tool error pulses
        // should raise a system notification and error sound.
        if let errorCode = Self.stringValue(message["errorCode"]), !errorCode.isEmpty {
            return false
        }
        if Self.stringValue(message["resumePhase"]) == "tool-result" {
            return false
        }
        return true
    }

    private func handlePulse(_ message: [String: Any]) {
        let state = Self.stringValue(message["state"]) ?? "IDLE"
        let ttl = max(250, Self.intValue(message["ttlMs"]) ?? 1800)
        let resumeState = Self.stringValue(message["resumeState"]) ?? statusState
        displayState = state
        showStatus(
            Self.stringValue(message["resumeMessage"]) ?? Self.labels[resumeState] ?? resumeState,
            Self.stringValue(message["resumeDetail"]) ?? "",
            resumeState,
            Self.persistentStates.contains(resumeState) ? nil : ttl + 2200
        )
        showOverlay(
            Self.stringValue(message["message"]) ?? Self.labels[state] ?? state,
            Self.stringValue(message["detail"]) ?? "",
            state,
            ttl
        )
        if Self.shouldNotifyPulse(message) {
            notifyAlert(state, detail: Self.stringValue(message["detail"]))
        }
    }

    private func handleTask(_ message: [String: Any]) {
        task = Self.stringValue(message["task"]) ?? ""
        showStatus(
            Self.stringValue(message["message"]) ?? task,
            Self.stringValue(message["detail"]) ?? "",
            statusState,
            Self.persistentStates.contains(statusState) ? nil : 6000
        )
    }

    private func applyConfig(_ message: [String: Any]) {
        if let url = message["openUrl"] as? String { webuiURL = url }
        if let label = message["openLabel"] as? String { openLabel = label }
        if let level = message["whisperLevel"] as? String, ["off", "low", "high"].contains(level) { whisperLevel = level }
        if let list = message["characters"] as? [[String: Any]] {
            characters = list.compactMap { item in
                guard let id = item["id"] as? String else { return nil }
                return (id: id, name: (item["name"] as? String) ?? id)
            }
        }
        if let value = message["character"] as? String { character = value }
        var changed = false
        if let value = Self.doubleValue(message["scale"]), value != scale {
            scale = Self.clampedScale(value)
            changed = true
        }
        if let value = Self.doubleValue(message["bubbleScale"]), value != bubbleScale {
            bubbleScale = Self.clampedBubbleScale(value)
            changed = true
        }
        if let value = message["reducedMotion"] as? Bool, value != reducedMotion {
            setReducedMotion(value)
            changed = true
        }
        if let value = message["soundEnabled"] as? Bool {
            soundEnabled = value
        }
        if let value = message["activityLevel"] as? String, ["quiet", "normal", "lively"].contains(value) {
            activityLevel = value
        }
        if let value = message["bubbleMode"] as? String, ["auto", "always", "hidden", "custom"].contains(value) {
            bubbleMode = value
            changed = true
        }
        if let value = message["bubbleStates"] as? [String] {
            bubbleStates = value
            changed = true
        }
        applyMotionConfig(message)
        if changed {
            resizeAndReposition()
            saveLayout()
        }
    }

    private func applyMotionConfig(_ message: [String: Any]) {
        if let value = Self.doubleValue(message["petOpacity"]) {
            petOpacity = min(100, max(10, value.rounded()))
            panel?.alphaValue = CGFloat(petOpacity / 100)
        }
        if let value = Self.doubleValue(message["playbackSpeed"]), Self.playbackSpeeds.contains(value) {
            playbackSpeed = value
            syncAnimTimer(resetClock: true)
        }
        if let value = message["throwStrength"] as? String, PetMotion.throwStrengthCaps[value] != nil {
            throwStrength = value
        }
        if let value = message["powerSaving"] as? Bool { powerSaving = value }
        if let value = message["dragPhysics"] as? Bool { dragPhysics = value }
        if let value = message["lockPosition"] as? Bool { lockPosition = value }
        if let value = message["shiftDrag"] as? Bool { shiftDrag = value }
        if let value = message["slingshot"] as? Bool { slingshot = value }
        if let value = message["dropGravity"] as? Bool { dropGravity = value }
        if let value = message["edgeProbe"] as? Bool { edgeProbe = value }
        if let value = message["noMove"] as? Bool { noMove = value }
    }

    /// A walk across the desktop in progress, and which way the pet faces.
    private struct Walk {
        let clip: String
        let startX: CGFloat
        let distance: CGFloat
        let loops: Int
        let curve: [Double]
        let durationMs: Double
        var elapsedMs: Double = 0
    }
    private var walk: Walk?
    private var facingRight = false
    /// Share of the frame width the whale's body takes up; walks keep the
    /// body, not the transparent frame, inside the screen.
    private static let walkBodyShare: CGFloat = 0.52

    /// Walk across the desktop while `clip` loops; say when done.
    private func startWalk(_ clip: String?) {
        guard let clip = clip, let source = parsedMoveClips[clip], let frames = model.clips[clip],
              !noMove, !reducedMotion, !dragging, fling == nil, dockEdge == nil else {
            report("input", ["type": "walk-end"])
            return
        }
        let screen = currentScreenFrame()
        let plan = PetMotion.planWalk(
            centerX: petX + petWidth / 2, left: screen.minX, right: screen.maxX,
            halfWidth: petWidth * Self.walkBodyShare / 2, scale: CGFloat(scale),
            stride: source.stride,
            pick: Double.random(in: 0..<1), reach: Double.random(in: 0...1)
        )
        guard let plan = plan else {
            report("input", ["type": "walk-end"])
            return
        }
        walk = Walk(
            clip: clip, startX: petX, distance: plan.direction * plan.distance, loops: plan.loops,
            curve: source.curve,
            durationMs: Double(plan.loops * frames.frames.count * frames.frameMs) / playbackSpeed
        )
        // The walking clips face left; walking right mirrors the pet.
        facingRight = plan.direction > 0
        syncPresentation()
    }

    private func advanceWalk(elapsedMs: Int) -> Bool {
        guard var current = walk else { return false }
        current.elapsedMs += Double(elapsedMs)
        walk = current
        let fraction = current.elapsedMs / max(1, current.durationMs)
        let progress = PetMotion.walkProgress(curve: current.curve, loops: current.loops, fraction: fraction)
        moveToPet(current.startX + current.distance * CGFloat(progress), petY)
        if fraction >= 1 { endWalk(report: true) }
        return true
    }

    /// Stop walking where the pet is; `report` tells the daemon it finished.
    private func endWalk(report finished: Bool) {
        guard walk != nil else { return }
        walk = nil
        facingRight = false
        saveLayout()
        syncPresentation()
        if finished { report("input", ["type": "walk-end"]) }
    }

    /// 弹弓弹射 while aiming: where the pointer was when aiming began (the
    /// window stays put), and the current pull.
    private var slingshotCursor: CGPoint?
    private var slingshotPull = CGVector.zero
    var aiming: Bool { slingshotCursor != nil }

    /// A right click while dragging starts aiming; another one goes back to
    /// dragging. Returns whether the pet is aiming now.
    func toggleSlingshot(cursor: CGPoint) -> Bool {
        if aiming {
            slingshotCursor = nil
            slingshotPull = .zero
        } else if slingshot && !reducedMotion {
            slingshotCursor = cursor
            slingshotPull = .zero
        }
        syncPresentation()
        return aiming
    }

    func updateSlingshot(cursor: CGPoint) {
        guard let anchor = slingshotCursor else { return }
        slingshotPull = PetMotion.slingshotPull(from: anchor, to: cursor, scale: CGFloat(scale))
        syncPresentation()
    }

    /// Esc while aiming: the pet stays where aiming began.
    func cancelSlingshot() {
        guard aiming else { return }
        slingshotPull = .zero
        endDrag()
    }

    /// Whether a press may move the pet: not locked, and SHIFT held when required.
    func canDrag(shiftHeld: Bool) -> Bool {
        lastTouch = CACurrentMediaTime()
        return !lockPosition && (shiftHeld || !shiftDrag)
    }

    func quit(reason: String, reportClosed: Bool = true) {
        guard !quitting else { return }
        quitting = true
        saveLayout()
        stopTimers()
        NotificationCenter.default.removeObserver(self)
        workspaceObservers.forEach { NSWorkspace.shared.notificationCenter.removeObserver($0) }
        workspaceObservers.removeAll()
        screenLockObservers.forEach { DistributedNotificationCenter.default().removeObserver($0) }
        screenLockObservers.removeAll()
        if reportClosed {
            ProtocolIO.shared.write([
                "protocolVersion": 1,
                "kind": "closed",
                "reason": reason,
                "timestamp": Self.epochMs(),
            ])
        }
        panel?.close()
        NSApp.terminate(nil)
    }

    // MARK: - Status helpers

    private func showStatus(_ message: String, _ detail: String, _ state: String, _ ttlMs: Int?) {
        statusMessage = message
        statusDetail = detail
        statusState = state
        statusDeadlineMs = ttlMs.map { Self.nowMs() + $0 }
    }

    private func showOverlay(_ message: String, _ detail: String, _ state: String, _ ttlMs: Int) {
        overlayMessage = message
        overlayDetail = detail.isEmpty ? statusDetail : detail
        overlayState = state
        overlayDeadlineMs = Self.nowMs() + ttlMs
    }

    private func clearOverlay() {
        overlayMessage = ""
        overlayDetail = ""
        overlayState = nil
        overlayDeadlineMs = nil
    }

    func currentCard() -> (title: String, detail: String, state: String)? {
        let now = Self.nowMs()
        if !overlayMessage.isEmpty, overlayDeadlineMs == nil || now < overlayDeadlineMs! {
            return (overlayMessage, overlayDetail, overlayState ?? statusState)
        }
        if !statusMessage.isEmpty, statusDeadlineMs == nil || now < statusDeadlineMs! {
            return (statusMessage, statusDetail, statusState)
        }
        return nil
    }

    private func bubbleVisible() -> Bool {
        if bubbleMode == "hidden" || dockEdge != nil { return false }
        if bubbleMode == "always" { return true }
        // Working, or something to say; an idle pet keeps quiet.
        if bubbleMode == "auto" { return tasks.count >= 2 || currentCard() != nil }
        if tasks.count >= 2 {
            return tasks.contains { task in
                guard let state = task["state"] as? String else { return false }
                return bubbleStates.contains(state)
            }
        }
        return bubbleStates.contains(overlayState ?? statusState)
    }

    static func isClaudeNotification(_ detail: String?) -> Bool {
        guard let detail = detail else { return false }
        return detail == "Claude" || detail.hasPrefix("Claude · ")
    }

    private func notifyAlert(_ state: String, detail: String? = nil) {
        if soundEnabled && state != "WAITING" {
            let filename = state == "SUCCESS" ? "success" : "error"
            // assetRoot is <assets>/pet; sounds sit beside it.
            var url = assetRoot.deletingLastPathComponent().appendingPathComponent("sounds/\(filename).wav")
            if !FileManager.default.fileExists(atPath: url.path) {
                // Other characters live outside the package; sounds stay in it.
                url = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
                    .deletingLastPathComponent().deletingLastPathComponent()
                    .appendingPathComponent("assets/sounds/\(filename).wav")
            }
            if let sound = NSSound(contentsOf: url, byReference: true) {
                sound.play()
            }
        }
        let content = UNMutableNotificationContent()
        let titles = ["SUCCESS": "任务完成", "ERROR": "任务出错", "WAITING": "需要你确认"]
        let fallbacks = ["SUCCESS": "Agent 任务已完成", "ERROR": "Agent 任务遇到问题", "WAITING": "Agent 在等你确认或回答"]
        content.title = titles[state] ?? "大肥鱼"
        content.body = (detail?.isEmpty == false ? detail : nil) ?? fallbacks[state] ?? ""
        content.sound = soundEnabled ? .default : nil
        let deliverWithOriginalIcon: () -> Void = {
            Permissions.requestNotificationAuthorizationIfNeeded()
            guard Bundle.main.bundleIdentifier != nil else { return }
            let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
            UNUserNotificationCenter.current().add(request) { error in
                if let error = error {
                    FileHandle.standardError.write(Data("Notification error: \(error)\n".utf8))
                }
            }
        }
        // Only the hub's exact Claude label uses the separately branded sender.
        // Codex and all other providers retain this helper's existing identity.
        if Self.isClaudeNotification(detail) {
            let executable = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Applications/Claude Notifications.app/Contents/MacOS/claude-notify")
            if FileManager.default.isExecutableFile(atPath: executable.path) {
                let notifier = Process()
                notifier.executableURL = executable
                notifier.arguments = ["--notify", content.title, content.body, soundEnabled ? "1" : "0"]
                notifier.standardInput = FileHandle.nullDevice
                notifier.standardOutput = FileHandle.nullDevice
                notifier.standardError = FileHandle.standardError
                notifier.terminationHandler = { child in
                    if child.terminationStatus != 0 { deliverWithOriginalIcon() }
                }
                do {
                    try notifier.run()
                    return
                } catch {
                    FileHandle.standardError.write(Data("Claude notifier launch error: \(error)\n".utf8))
                }
            }
        }
        deliverWithOriginalIcon()
    }

    // MARK: - Rendering

    private func syncPresentation(forceBubble: Bool = false) {
        guard !screenInactive, !userHidden, !quitting else { return }
        syncPetLayer()
        syncBubbleView(force: forceBubble)
        updateClickThrough()
        syncAnimTimer()
    }

    private func syncPetLayer() {
        guard let view = contentView, !screenInactive, !userHidden, !quitting else { return }
        let contentsScale = panel?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
        let largest = max(maxClipWidth, maxFrameWidth, maxFrameHeight)
        let target = largest * min(1, scale * pixelScale * contentsScale)
        let context = PrefetchContext(clip: model.activeClipName, targetMaxPixelSize: target, advancing: isClipAdvancing)
        if prefetchContext != context {
            frameCache.cancelPrefetch()
            prefetchContext = context
            prefetchedFrameIndex = nil
        }
        let decoded = frameCache.frame(model.frame, targetMaxPixelSize: target)
        if context.advancing && prefetchedFrameIndex != model.frameIndex {
            prefetchedFrameIndex = model.frameIndex
            let frames = model.activeClip.frames
            let nextFrames = (1...3).compactMap { offset -> String? in
                let index = model.frameIndex + offset
                if index < frames.count { return frames[index] }
                return model.loop ? frames[index % frames.count] : nil
            }
            frameCache.prefetch(nextFrames, targetMaxPixelSize: target)
        }
        var opacity: Float = 1
        var fadeDecoded: DecodedFrame?
        if decoded != nil, let from = fadeFromFrame, let image = frameCache.frame(from, targetMaxPixelSize: target) {
            let progress = (CACurrentMediaTime() - fadeStarted) / fadeDuration
            opacity = Float(min(1, pow(progress, 0.7)))
            fadeDecoded = image
        }

        let pet = petRect()
        let angle = PetGeometry.dockAngle(edge: dockEdge, engaged: dockEngaged) + tilt
        var transform = CGAffineTransform(rotationAngle: angle * .pi / 180)
        if let started = squashStartedAt, let squash = PetMotion.squash(elapsedMs: (CACurrentMediaTime() - started) * 1000) {
            // In flipped view coordinates, +y is down: squash about the feet.
            transform = transform.translatedBy(x: 0, y: pet.height / 2)
                .scaledBy(x: squash.x, y: squash.y).translatedBy(x: 0, y: -pet.height / 2)
        }
        if facingRight { transform = transform.scaledBy(x: -1, y: 1) }
        if aiming {
            let stretch = PetMotion.slingshotStretch(slingshotPull, scale: CGFloat(scale))
            transform = transform.scaledBy(x: stretch.x, y: stretch.y)
        }
        let layerTransform = CATransform3DMakeAffineTransform(transform)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        func update(_ layer: CALayer, _ frame: DecodedFrame?, opacity: Float) {
            guard let frame = frame else {
                layer.isHidden = true
                layer.contents = nil
                return
            }
            layer.isHidden = false
            // CGImage contents are already upright in the flipped PetView.
            if (layer.contents as AnyObject?) !== frame.cgImage { layer.contents = frame.cgImage }
            layer.bounds = CGRect(x: 0, y: 0, width: frame.sourceSize.width * pet.width / maxFrameWidth, height: pet.height)
            layer.position = CGPoint(x: pet.midX, y: pet.midY)
            layer.contentsScale = contentsScale
            layer.opacity = opacity
            layer.transform = layerTransform
        }
        update(view.fadeLayer, fadeDecoded, opacity: 1)
        update(view.petLayer, decoded, opacity: opacity)
    }

    private struct BubbleRenderKey: Equatable {
        struct TaskRow: Equatable {
            let state: String
            let line: String
        }
        let visible: Bool
        let rect: NSRect?
        let petMidX: CGFloat
        let title: String?
        let detail: String?
        let footer: String
        let bubbleScale: Double
        let tasksCount: Int
        let tasksSignature: [TaskRow]
        let boundsSize: NSSize
    }
    private var lastBubbleRenderKey: BubbleRenderKey?

    private func syncBubbleView(force: Bool = false) {
        guard let view = contentView, !screenInactive, !userHidden, !quitting else { return }
        let visible = bubbleVisible()
        let rect = visible ? bubbleRect() : .zero
        let drawsCard = rect.width > 0 && rect.height > 0
        let content = drawsCard ? bubbleContent() : nil
        let rows: [BubbleRenderKey.TaskRow] = drawsCard && tasks.count >= 2 ? tasks.prefix(3).map { task in
            let state = Self.stringValue(task["state"]) ?? "IDLE"
            return BubbleRenderKey.TaskRow(state: state, line: TaskCard.line(stateLabel: Self.labels[state] ?? state, task: task))
        } : []
        let key = BubbleRenderKey(visible: visible, rect: drawsCard ? rect : nil,
                                  petMidX: drawsCard ? petRect().midX : 0,
                                  title: content?.title, detail: content?.detail, footer: drawsCard ? balanceSummary : "",
                                  bubbleScale: drawsCard ? bubbleScale : 0, tasksCount: rows.isEmpty ? 0 : tasks.count,
                                  tasksSignature: rows, boundsSize: view.bounds.size)
        guard force || lastBubbleRenderKey != key else { return }
        lastBubbleRenderKey = key
        view.bubbleView.needsDisplay = true
    }

    func drawCard(in view: NSView) {
        guard bubbleVisible() else { return }
        let rect = bubbleRect()
        guard rect.width > 0, rect.height > 0 else { return }
        drawBubbleShape(rect)
        let s = bubbleScale
        if tasks.count >= 2 {
            drawTaskCard(rect: rect)
        } else if let content = bubbleContent() {
            let layout = singleCardLayout(content)
            let textRect = rect.insetBy(dx: 16 * s, dy: 0)
            layout.title.draw(with: NSRect(x: textRect.minX, y: rect.minY + 12 * s,
                                          width: textRect.width, height: layout.titleHeight),
                              options: Self.wrappedTextOptions)
            if !content.detail.isEmpty {
                layout.detail.draw(with: NSRect(x: textRect.minX, y: rect.minY + 16 * s + layout.titleHeight,
                                               width: textRect.width, height: layout.detailHeight),
                                   options: Self.wrappedTextOptions)
            }
        }
        if !balanceSummary.isEmpty {
            drawText(balanceSummary,
                     in: NSRect(x: rect.minX + 16 * s, y: rect.maxY - footerHeight - 2 * s,
                                width: rect.width - 32 * s, height: footerHeight),
                     font: bubbleFooterFont, color: Self.bubbleSubtext, alignment: .center)
        }
    }

    /// White rounded bubble with a tail pointing down at the pet's head.
    private func drawBubbleShape(_ rect: NSRect) {
        let s = bubbleScale
        let radius = min(18 * s, rect.height / 2)
        let path = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
        let tailWidth = Self.bubbleTail.width * s
        let tailX = min(max(petRect().midX, rect.minX + radius + tailWidth / 2), rect.maxX - radius - tailWidth / 2)
        let tail = NSBezierPath()
        // The content view is flipped: larger y is further down.
        tail.move(to: NSPoint(x: tailX - tailWidth / 2, y: rect.maxY - 1))
        tail.line(to: NSPoint(x: tailX, y: rect.maxY + Self.bubbleTail.height * s))
        tail.line(to: NSPoint(x: tailX + tailWidth / 2, y: rect.maxY - 1))
        tail.close()
        path.append(tail)
        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowBlurRadius = 8
        shadow.shadowOffset = NSSize(width: 0, height: -2)
        shadow.shadowColor = Self.bubbleShadow
        shadow.set()
        Self.bubbleFill.setFill()
        path.fill()
        NSGraphicsContext.restoreGraphicsState()
    }

    private func drawTaskCard(rect: NSRect) {
        let s = bubbleScale
        let textX = rect.minX + 16 * s
        let textWidth = max(40, rect.width - 32 * s)
        let titleFont = bubbleTitleFont
        let detailFont = bubbleDetailFont
        drawText(
            "\(tasks.count) 个任务进行中",
            in: NSRect(x: textX, y: rect.minY + 12 * s, width: textWidth, height: max(12, 20 * s)),
            font: titleFont,
            color: Self.bubbleText
        )

        for (index, task) in tasks.prefix(3).enumerated() {
            let rowY = rect.minY + (38 + CGFloat(index) * 22) * s
            let state = Self.stringValue(task["state"]) ?? "IDLE"
            let stateLabel = Self.labels[state] ?? state
            let line = TaskCard.line(stateLabel: stateLabel, task: task)
            let (_, fgHex) = Self.statusColors[state] ?? ("#ECEEF1", "#747A84")
            Self.hex(fgHex).setFill()
            NSBezierPath(ovalIn: NSRect(x: textX, y: rowY + 4 * s, width: 8 * s, height: 8 * s)).fill()
            drawText(
                line,
                in: NSRect(x: textX + 14 * s, y: rowY, width: textWidth - 14 * s, height: max(12, 20 * s)),
                font: detailFont,
                color: Self.bubbleSubtext
            )
        }
        if tasks.count > 3 {
            drawText(
                "还有 \(tasks.count - 3) 个任务…",
                in: NSRect(x: textX + 14 * s, y: rect.minY + (38 + 3 * 22) * s,
                           width: textWidth, height: max(12, 20 * s)),
                font: detailFont,
                color: Self.bubbleSubtext
            )
        }
    }

    private func drawText(_ text: String, in rect: NSRect, font: NSFont, color: NSColor,
                          alignment: NSTextAlignment = .left) {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byTruncatingTail
        paragraph.alignment = alignment
        let attributes: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: color,
            .paragraphStyle: paragraph,
        ]
        (text as NSString).draw(in: rect, withAttributes: attributes)
    }

    private func strokeLine(from: NSPoint, to: NSPoint, width: CGFloat, color: NSColor) {
        color.setStroke()
        let path = NSBezierPath()
        path.lineWidth = width
        path.lineCapStyle = .round
        path.move(to: from)
        path.line(to: to)
        path.stroke()
    }

    // MARK: - Misc

    private func maybeSaveSnapshot() {
        guard let snapshotURL = snapshotURL, !snapshotSaved, !isHeadless() else { return }
        snapshotSaved = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { [weak self] in
            guard let self = self, let view = self.contentView else { return }
            view.layoutSubtreeIfNeeded()
            view.displayIfNeeded()
            guard let layer = view.layer else { return }
            let scale = view.window?.backingScaleFactor ?? 1
            let bounds = view.bounds
            guard let context = CGContext(data: nil, width: Int(ceil(bounds.width * scale)),
                                          height: Int(ceil(bounds.height * scale)), bitsPerComponent: 8,
                                          bytesPerRow: 0, space: PetFrameCache.colorSpace,
                                          bitmapInfo: PetFrameCache.bitmapInfo) else { return }
            // CALayer renders in the flipped view's coordinates, whereas a
            // bitmap context starts at the lower left.
            context.translateBy(x: 0, y: CGFloat(context.height))
            context.scaleBy(x: scale, y: -scale)
            layer.render(in: context)
            guard let image = context.makeImage(),
                  let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else { return }
            try? data.write(to: snapshotURL)
        }
    }

    private func logEvent(_ message: [String: Any]) {
        guard let eventLogURL = eventLogURL,
              let data = try? JSONSerialization.data(withJSONObject: message),
              let line = String(data: data, encoding: .utf8) else { return }
        let payload = Data((line + "\n").utf8)
        if let handle = try? FileHandle(forWritingTo: eventLogURL) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: payload)
        } else {
            try? payload.write(to: eventLogURL)
        }
    }

    static func clampedScale(_ value: Double) -> Double {
        PetLayout.clampScale(value)
    }

    static func clampedBubbleScale(_ value: Double) -> Double {
        PetLayout.clampBubbleScale(value)
    }

    private static func stringValue(_ value: Any?) -> String? {
        if let string = value as? String { return string }
        if let number = value as? NSNumber { return number.stringValue }
        return nil
    }

    private static func intValue(_ value: Any?) -> Int? {
        if let int = value as? Int { return int }
        if let double = value as? Double { return Int(double) }
        if let string = value as? String { return Int(string) }
        return nil
    }

    private static func doubleValue(_ value: Any?) -> Double? {
        if let double = value as? Double { return double }
        if let int = value as? Int { return Double(int) }
        if let string = value as? String { return Double(string) }
        return nil
    }

    private static func nowMs() -> Int {
        Int(CACurrentMediaTime() * 1000)
    }

    private static func epochMs() -> Int {
        Int(Date().timeIntervalSince1970 * 1000)
    }

    private func reportSettings(_ values: [String: Any]) {
        ProtocolIO.shared.write([
            "protocolVersion": 1,
            "kind": "settings",
            "timestamp": Self.epochMs(),
        ].merging(values) { _, new in new })
    }

    private static func hex(_ hex: String) -> NSColor {
        let value = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        if value.count == 6 {
            let red = Double(Int(value.prefix(2), radix: 16) ?? 0) / 255
            let green = Double(Int(value.dropFirst(2).prefix(2), radix: 16) ?? 0) / 255
            let blue = Double(Int(value.dropFirst(4).prefix(2), radix: 16) ?? 0) / 255
            return NSColor(calibratedRed: red, green: green, blue: blue, alpha: 1)
        }
        return .gray
    }
}
