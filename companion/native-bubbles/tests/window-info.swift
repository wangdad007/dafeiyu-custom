import AppKit
import ApplicationServices
let pid = Int32(CommandLine.arguments[1])!
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] ?? []
let own = windows.compactMap { row -> [String:Any]? in
    guard (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
          let id = row[kCGWindowNumber as String] as? NSNumber,
          let bounds = row[kCGWindowBounds as String] as? NSDictionary,
          let rect = CGRect(dictionaryRepresentation:bounds), rect.width > 40, rect.height > 40 else { return nil }
    return ["id":id,"width":rect.width,"height":rect.height]
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:own))
