// evict <path>: removes the local copy of one cloud file (iCloud Drive or a
// File Provider domain: OneDrive, Google Drive, Dropbox, Box) with
// FileManager.evictUbiquitousItem(at:), what Finder's Remove Download does.
// The file stays in the cloud and downloads again when opened. Compiled on
// first use by the program (engine/macos/cloudEvictor.ts); never wrapped in
// NSFileCoordinator (that deadlocks). Prints one JSON object:
// {"path", "ubiquitous": true|false|null, "ok": true|false,
//  "error": null | {"domain", "code", "message", "underlying": null | {"domain", "code"}}}
// The system refuses a file with changes not uploaded yet and one open
// elsewhere; it does not respect Keep Downloaded, so the caller checks pins.
import Foundation

func describe(_ error: NSError) -> [String: Any] {
  var found: [String: Any] = [
    "domain": error.domain, "code": error.code, "message": error.localizedDescription,
    "underlying": NSNull(),
  ]
  if let under = error.userInfo[NSUnderlyingErrorKey] as? NSError {
    found["underlying"] = ["domain": under.domain, "code": under.code]
  }
  return found
}

func emit(_ result: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]),
    let text = String(data: data, encoding: .utf8)
  else { exit(3) }
  print(text)
}

let arguments = CommandLine.arguments
guard arguments.count == 2 else {
  FileHandle.standardError.write(Data("usage: evict <path>\n".utf8))
  exit(2)
}
let path = arguments[1]
let url = URL(fileURLWithPath: path)
let values = try? url.resourceValues(forKeys: [.isUbiquitousItemKey])
let ubiquitous = values?.isUbiquitousItem
var result: [String: Any] = [
  "path": path, "ubiquitous": ubiquitous ?? NSNull(), "ok": false, "error": NSNull(),
]
if ubiquitous == true {
  do {
    try FileManager.default.evictUbiquitousItem(at: url)
    result["ok"] = true
  } catch {
    result["error"] = describe(error as NSError)
  }
}
emit(result)
