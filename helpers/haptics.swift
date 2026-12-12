import AppKit
import Foundation

func resolvePattern(_ raw: String) -> NSHapticFeedbackManager.FeedbackPattern? {
  switch raw {
  case "generic":
    return .generic
  case "alignment":
    return .alignment
  case "levelChange":
    return .levelChange
  default:
    return nil
  }
}

let args = CommandLine.arguments
if args.count > 1 && args[1] == "--daemon" {
  // Persistent stdin-line mode: eliminates ~250ms AppKit cold-launch overhead per click.
  let performer = NSHapticFeedbackManager.defaultPerformer
  while let line = readLine(strippingNewline: true) {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    if trimmed == "quit" || trimmed == "exit" { break }
    guard let pattern = resolvePattern(trimmed) else {
      print("{\"ok\":false,\"error\":\"invalid pattern\"}")
      fflush(stdout)
      continue
    }
    performer.perform(pattern, performanceTime: .now)
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.005))
    print("{\"ok\":true,\"pattern\":\"\(trimmed)\"}")
    fflush(stdout)
  }
  exit(0)
}

let raw = args.count > 1 ? args[1] : "generic"
guard let pattern = resolvePattern(raw) else {
  let err = "{\"ok\":false,\"error\":\"invalid pattern\"}\n"
  FileHandle.standardError.write(Data(err.utf8))
  exit(2)
}

NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now)
// Short settle tick so AppKit dispatches the actuator event before process exit.
RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
print("{\"ok\":true,\"pattern\":\"\(raw)\"}")
