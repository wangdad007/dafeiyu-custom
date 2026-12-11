extension PetController {
    func runBubbleLayoutAssertions() -> Int {
        var checks = 0
        func check(_ ok: @autoclosure () -> Bool, _ label: String) {
            guard ok() else { fatalError("FAIL: \(label)") }
            checks += 1
        }
        func close(_ a: CGFloat, _ b: CGFloat) -> Bool { abs(a - b) < 0.01 }
        func anchor() -> NSPoint {
            NSPoint(x: panel!.frame.minX + petRect().minX, y: panel!.frame.maxY - petRect().maxY)
        }
        func send(_ kind: String, _ values: [String: Any] = [:]) {
            var message = values; message["kind"] = kind; apply(message)
        }
        func state(_ title: String, _ detail: String = "") {
            send("state", ["state": "IDLE", "message": title, "detail": detail])
        }
        let chinese = String(repeating: "主人，别只顾着忙啦，也给肩膀放个小假。", count: 4)
        let eighty = String(chinese.prefix(80))
        let samples = ["主人，我在这儿。", "主人，认真归认真，也要给自己留一点休息时间哦。", eighty,
                       "Careful, captain: your shoulders deserve a tiny break before the next adventure!",
                       String(repeating: "W", count: 80), "主人，debugging 再忙，也别忘了给肩膀放个小假哦。", "第一行\n第二行\n第三行"]
        for s in [0.5, 0.8, 1.0, 1.5, 2.0, 3.0] {
            send("config", ["bubbleScale": s, "scale": 0.5, "reducedMotion": true, "soundEnabled": false, "bubbleMode": "auto", "dragPhysics": false])
            send("balance", ["summary": ""])
            for text in samples {
                state(text)
                let layout = singleCardLayout((text, ""))
                check(layout.size == bubbleRect().size, "drawing and measured sizes agree")
                check(layout.size.width <= ceil(300 * s), "maximum width unchanged")
                check(layout.size.height >= 44 * s, "minimum height retained")
                check((layout.title.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as! NSParagraphStyle).lineBreakMode == .byWordWrapping, "single card wraps")
                let storage = NSTextStorage(attributedString: layout.title)
                let manager = NSLayoutManager(); manager.usesFontLeading = true
                let container = NSTextContainer(size: NSSize(width: layout.size.width - 32 * s, height: layout.titleHeight))
                container.lineFragmentPadding = 0
                storage.addLayoutManager(manager); manager.addTextContainer(container)
                let glyphs = manager.glyphRange(for: container)
                check(glyphs.length == manager.numberOfGlyphs, "all glyphs fit measured title: \(s), \(text.prefix(12))")
                check(manager.usedRect(for: container).maxY <= layout.titleHeight + 0.01, "title has no vertical clipping")
                if text == eighty { check(layout.titleHeight > 20 * s, "80 Chinese characters span multiple lines") }
            }
            state("主人，继续加油哦。", eighty)
            send("balance", ["summary": "本地测试 · 余额页脚"])
            let layout = singleCardLayout((statusMessage, statusDetail))
            let detailBottom = 16 * s + layout.titleHeight + layout.detailHeight
            let footerTop = layout.size.height - footerHeight - 2 * s
            check(detailBottom <= footerTop, "wrapped detail does not overlap footer")
            let first = layout.size
            send("config", ["scale": 1.4])
            check(bubbleRect().size == first, "pet scale does not scale text twice")
            send("tasks", ["tasks": [["state":"WORKING"], ["state":"WORKING"]]])
            check(bubbleRect().size == NSSize(width:300*s, height:84*s+footerHeight), "two-task layout unchanged")
            send("tasks", ["tasks": Array(repeating: ["state":"WORKING"], count: 4)])
            check(bubbleRect().height == 128*s+footerHeight, "four-task layout unchanged")
            send("tasks", ["tasks": [["state":"IDLE"]]])
            check(bubbleRect().size == first, "single-card layout restored after task list")
        }
        send("tasks", ["tasks": []]); send("balance", ["summary":""])
        send("config", ["bubbleScale":1.0,"scale":0.5])
        let screen = currentScreenFrame()
        moveToPet(screen.midX - petWidth/2, screen.minY + 60)
        state("短句")
        let initialAnchor = anchor(), shortSize = panel!.frame.size
        state(eighty)
        check(anchor() == initialAnchor, "pet anchor unchanged when growing")
        check(panel!.frame.height > shortSize.height, "window grows for long title")
        state("短句")
        check(panel!.frame.size == shortSize, "window shrinks again")
        check(anchor() == initialAnchor, "pet anchor unchanged when shrinking")
        // SAY cap, idle gate, TTL and whitespace admission are the actual protocol path.
        send("say", ["message":String(repeating:"字",count:100),"ttlMs":6000])
        check(currentCard()!.title.count == 80, "SAY still caps at 80")
        send("state", ["state":"WORKING","message":"忙碌中","detail":""])
        send("say", ["message":"不应显示"])
        check(currentCard()!.title == "忙碌中", "ordinary SAY still blocked while busy")
        state("短状态")
        send("say", ["message":eighty,"ttlMs":1500])
        let longHeight = panel!.frame.height
        overlayDeadlineMs = Self.nowMs() + 60
        RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        check(currentCard()?.title == "短状态", "overlay expiry reveals underlying status")
        check(panel!.frame.height < longHeight, "overlay expiry shrinks reduced-motion window")
        statusDeadlineMs = Self.nowMs() + 60
        RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        check(currentCard() == nil, "status expires without messages")
        check(cachedBubbleLayout?.layout.title.string == "短状态", "expiry does not generate content")
        state(eighty)
        let longStatusHeight = panel!.frame.height
        statusDeadlineMs = Self.nowMs() + 60
        RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        check(currentCard() == nil && panel!.frame.height < longStatusHeight, "long status expiry shrinks window")
        send("pulse", ["state":"THINKING", "message":"短覆盖层", "detail":"短详情",
                       "resumeState":"WORKING", "resumeMessage":eighty, "resumeDetail":"", "ttlMs":250])
        let shortPulseHeight = panel!.frame.height
        check(currentCard()?.title == "短覆盖层", "pulse displays final overlay, not intermediate status")
        overlayDeadlineMs = Self.nowMs() + 60
        RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        check(currentCard()?.title == eighty && panel!.frame.height > shortPulseHeight, "pulse expiry grows to long underlying status")
        let cachedTitle = singleCardLayout((eighty, "")).title
        check(singleCardLayout((eighty, "")).title === cachedTitle, "unchanged text reuses measured layout")
        state("拖拽前")
        beginDrag(); let during = panel!.frame
        // Regular state/detail updates still arrive while dragging.
        state(eighty, eighty)
        check(panel!.frame == during, "no resize mid-drag")
        let beforeRelease = anchor()
        endDrag()
        check(panel!.frame.height > during.height, "deferred resize runs on release")
        check(anchor() == beforeRelease, "release preserves screen anchor")
        // The tall title slides down at the upper screen edge without clipping
        // against the panel bottom, even with the smallest pet and largest text.
        send("config", ["bubbleScale":3.0,"scale":0.5])
        state(eighty)
        moveToPet(screen.midX - petWidth/2, screen.maxY - petHeight - 8)
        let topAnchor = anchor(), topCard = bubbleRect(), bounds = contentView!.bounds
        check(bounds.contains(topCard), "screen-top card stays in drawable panel")
        check(topCard.maxY + Self.bubbleTail.height * bubbleScale <= bounds.maxY, "screen-top tail stays in panel")
        let cardTopOnScreen = panel!.frame.maxY - topCard.minY
        check(cardTopOnScreen <= screen.maxY, "screen-top card stays below menu bar")
        state("短句")
        check(close(anchor().x, topAnchor.x) && close(anchor().y, topAnchor.y), "screen-top shrink preserves anchor: \(topAnchor) -> \(anchor()), pet=\(petX),\(petY)")
        // Actual production notification predicate, not a copied implementation.
        for value in ["Claude", "Claude · 任务"] { check(Self.isClaudeNotification(value), "Claude routing retained") }
        for value: String? in [nil, "Codex", "Other", "ClaudeX", "Not Claude", "claude", "Claude·任务"] { check(!Self.isClaudeNotification(value), "other providers unchanged") }
        return checks
    }
}
