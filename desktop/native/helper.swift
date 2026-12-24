// The two things Flash needs from macOS that Electron can't do:
//   flash-helper beacon                  says over Bluetooth where this computer is
//   flash-helper finder status|add|remove <Flash.app>   the icon in Finder's toolbar
//   flash-helper join                                   a phone's own Wi-Fi, and back again
import CoreBluetooth
import CoreWLAN
import Foundation

func say(_ text: String) { FileHandle.standardOutput.write((text + "\n").data(using: .utf8)!) }

// MARK: - Bluetooth

/// Reads one service UUID per line and advertises the latest. "off" stops. Ends when Flash does.
final class Beacon: NSObject, CBPeripheralManagerDelegate {
    private var manager: CBPeripheralManager!
    private var uuid: CBUUID?

    func run() -> Never {
        manager = CBPeripheralManager(delegate: self, queue: .main, options: [CBPeripheralManagerOptionShowPowerAlertKey: false])
        Thread.detachNewThread {
            while let line = readLine() { DispatchQueue.main.async { self.show(line) } }
            exit(0)
        }
        RunLoop.main.run()
        exit(0)
    }

    private func show(_ line: String) {
        uuid = UUID(uuidString: line).map { CBUUID(nsuuid: $0) }
        refresh()
    }

    private func refresh() {
        guard manager.state == .poweredOn else { return }
        manager.stopAdvertising()
        if let uuid { manager.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [uuid]]) }
    }

    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        switch peripheral.state {
        case .poweredOn: refresh()
        case .poweredOff: say("off")
        case .unauthorized: say("denied")
        case .unsupported: say("unsupported")
        default: break
        }
    }

    func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        say(error.map { "problem \($0.localizedDescription)" } ?? "on")
    }
}

// MARK: - Finder's toolbar

/// The toolbar is a list of names plus, for apps and folders, a file URL under the same position.
/// Finder turns that URL into the app's number on the disk. An update brings a new app with a new number, so the icon
/// stays with the old one, wherever that is now. The alias Finder keeps beside it still knows the path.
enum Toolbar {
    static let item = "com.apple.finder.loc "

    /// "there", "lost" when the icon belongs to an earlier Flash, or "missing". Until 0.5 the icon was [app] itself, now it is the [button].
    static func status(_ config: [String: Any], _ app: URL, _ button: URL) -> String { find(config, app, button).map { $0.lost ? "lost" : "there" } ?? "missing" }

    private static func find(_ config: [String: Any], _ app: URL, _ button: URL) -> (at: Int, lost: Bool)? {
        let own = button.standardizedFileURL.path, earlier = [own, app.standardizedFileURL.path]
        var lost: Int?
        for (key, value) in config["TB Item Plists"] as? [String: Any] ?? [:] {
            guard let at = Int(key), let entry = value as? [String: Any], let text = entry["_CFURLString"] as? String, let url = URL(string: text) else { continue }
            let now = url.standardizedFileURL.path, before = remembered(entry)
            if now == own { return (at, false) }
            if earlier.contains(now) || before.map(earlier.contains) == true || trashed(now, app) || trashed(before, app) { lost = min(at, lost ?? at) }
        }
        return lost.map { ($0, true) }
    }

    /// The path in the alias, without looking for what is there now.
    private static func remembered(_ entry: [String: Any]) -> String? {
        guard let alias = entry["_CFURLAliasData"] as? Data,
              let bookmark = CFURLCreateBookmarkDataFromAliasRecord(nil, alias as CFData)?.takeRetainedValue(),
              let path = CFURLCreateResourcePropertyForKeyFromBookmarkData(nil, kCFURLPathKey, bookmark)?.takeRetainedValue() as? String else { return nil }
        return URL(fileURLWithPath: path, isDirectory: true).standardizedFileURL.path
    }

    /// Whether this is a copy of the app that was thrown away. Goes by the name alone: opening a file could make macOS
    /// ask for permission. In the Trash it may have become "Flash 10.41.07.app".
    private static func trashed(_ path: String?, _ app: URL) -> Bool {
        guard let path, path.contains("/.Trash") else { return false }
        let name = (path as NSString).lastPathComponent, own = app.deletingPathExtension().lastPathComponent
        return name == "\(own).app" || (name.hasPrefix("\(own) ") && name.hasSuffix(".app"))
    }

    private static func entry(_ button: URL) -> [String: Any] { ["_CFURLString": button.absoluteString, "_CFURLStringType": 15] }

    static func adding(_ config: [String: Any], _ app: URL, _ button: URL) -> [String: Any]? {
        if let old = find(config, app, button) {
            guard old.lost, var plists = config["TB Item Plists"] as? [String: Any] else { return nil }
            plists["\(old.at)"] = entry(button)
            return config.merging(["TB Item Plists": plists]) { $1 }
        }
        guard var names = (config["TB Item Identifiers"] ?? config["TB Default Item Identifiers"]) as? [String] else { return nil }
        // Beside AirDrop when it is there, else before the search field.
        let at = names.firstIndex(of: "com.apple.finder.AirD").map { $0 + 1 } ?? names.lastIndex(of: "com.apple.finder.SRCH") ?? names.count
        names.insert(item, at: at)
        var plists = shifted(config, from: at, by: 1)
        plists["\(at)"] = entry(button)
        return config.merging(["TB Item Identifiers": names, "TB Item Plists": plists]) { $1 }
    }

    static func removing(_ config: [String: Any], _ app: URL, _ button: URL) -> [String: Any]? {
        guard let at = find(config, app, button)?.at, var names = config["TB Item Identifiers"] as? [String], names.indices.contains(at) else { return nil }
        names.remove(at: at)
        var result = config
        result["TB Item Identifiers"] = names
        var without = config
        without["TB Item Plists"] = (config["TB Item Plists"] as? [String: Any])?.filter { $0.key != "\(at)" }
        let plists = shifted(without, from: at, by: -1)
        result["TB Item Plists"] = plists.isEmpty ? nil : plists
        return result
    }

    private static func shifted(_ config: [String: Any], from at: Int, by step: Int) -> [String: Any] {
        var moved: [String: Any] = [:]
        for (key, value) in config["TB Item Plists"] as? [String: Any] ?? [:] {
            guard let n = Int(key) else { continue }
            moved["\(n >= at ? n + step : n)"] = value
        }
        return moved
    }
}

/// The little app that is the icon, see button.swift. It is made here and not shipped, because macOS doesn't let an app that
/// can be sent to others have an icon of its own shape. Its folder stays the same through updates, so Finder doesn't lose it.
enum ToolbarButton {
    static func make(_ button: URL, for app: URL) throws {
        let parts = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
        let any: [String: Any] = ["CFBundleTypeName": "Any file", "CFBundleTypeRole": "Viewer", "LSHandlerRank": "None",
                                  "CFBundleTypeExtensions": ["*"], "CFBundleTypeOSTypes": ["****", "fold", "disk"]]
        let info: [String: Any] = [
            "CFBundleIdentifier": "app.flash.desktop.button", "CFBundleName": "Flash", "CFBundleExecutable": "Flash", "CFBundlePackageType": "APPL",
            "CFBundleShortVersionString": "1.0", "CFBundleVersion": "1", "LSMinimumSystemVersion": "13.0", "LSUIElement": true,
            "CFBundleDocumentTypes": [any], "FlashApp": app.path,
        ]
        let program = button.appendingPathComponent("Contents/MacOS/Flash"), picture = button.appendingPathComponent("Icon\r")
        try FileManager.default.createDirectory(at: program.deletingLastPathComponent(), withIntermediateDirectories: true)
        var new = try put(Data(contentsOf: parts.appendingPathComponent("flash-button")), program)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: program.path)
        new = try put(PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0), button.appendingPathComponent("Contents/Info.plist")) || new

        // The way Finder keeps the icon a person gives to a folder: in a hidden file inside it.
        let fork = resource(try Data(contentsOf: parts.appendingPathComponent("finder.icns")))
        if read("com.apple.ResourceFork", picture) != fork {
            try Data().write(to: picture)
            try write("com.apple.ResourceFork", fork, picture)
            try write("com.apple.FinderInfo", Data([Data("iconMACS".utf8), short(0x4000), Data(count: 22)].joined()), picture) // hidden
            try write("com.apple.FinderInfo", Data([Data(count: 8), short(0x0400), Data(count: 22)].joined()), button) // has an icon of its own
            new = true
        }
        if new { try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: button.path) } // or macOS shows the icon it remembers
    }

    private static func put(_ data: Data, _ file: URL) throws -> Bool {
        if (try? Data(contentsOf: file)) == data { return false }
        try data.write(to: file, options: .atomic)
        return true
    }

    /// A resource file with one resource in it: the icon.
    private static func resource(_ icon: Data) -> Data {
        let data = long(icon.count) + icon
        let map: [Data] = [Data(count: 24), short(28), short(50), short(0), Data("icns".utf8), short(0), short(10), short(-16455), short(-1), long(0), long(0)]
        let index = Data(map.joined())
        let head: [Data] = [long(256), long(256 + data.count), long(data.count), long(index.count), Data(count: 240)]
        return Data(head.joined()) + data + index
    }

    private static func long(_ n: Int) -> Data { withUnsafeBytes(of: Int32(n).bigEndian) { Data($0) } }
    private static func short(_ n: Int) -> Data { withUnsafeBytes(of: Int16(n).bigEndian) { Data($0) } }

    private static func write(_ name: String, _ data: Data, _ file: URL) throws {
        if data.withUnsafeBytes({ setxattr(file.path, name, $0.baseAddress, data.count, 0, 0) }) != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }

    private static func read(_ name: String, _ file: URL) -> Data? {
        let size = getxattr(file.path, name, nil, 0, 0, 0)
        guard size > 0 else { return nil }
        var data = Data(count: size)
        return data.withUnsafeMutableBytes { getxattr(file.path, name, $0.baseAddress, size, 0, 0) } == size ? data : nil
    }
}

func finder(_ action: String, _ app: URL, _ button: URL) -> Never {
    // Tests point this at a scratch domain instead of the real Finder.
    let domain = (ProcessInfo.processInfo.environment["FLASH_FINDER_DOMAIN"] ?? "com.apple.finder") as CFString
    let key = "NSToolbar Configuration Browser" as CFString
    // Also when the icon is already there: an update may have brought a new one.
    if action == "add" { do { try ToolbarButton.make(button, for: app) } catch { say("failed \(error.localizedDescription)"); exit(4) } }
    CFPreferencesAppSynchronize(domain)
    guard let config = CFPreferencesCopyAppValue(key, domain) as? [String: Any] else { say("unknown"); exit(3) }
    switch action {
    case "status": say(Toolbar.status(config, app, button))
    case "add", "remove":
        guard let new = action == "add" ? Toolbar.adding(config, app, button) : Toolbar.removing(config, app, button) else { say("unchanged"); exit(0) }
        CFPreferencesSetAppValue(key, new as CFDictionary, domain)
        say(CFPreferencesAppSynchronize(domain) ? "changed" : "failed")
    default: say("unknown"); exit(2)
    }
    exit(0)
}

// MARK: - Direct link

/// Joins a phone's own Wi-Fi for as long as Flash wants it, then brings back the one before.
/// Reads {"ssid","pass","ip"}, then "go" and "leave", one per line. The end of the input means
/// Flash is gone, which counts as "leave". Says found, joined, home, missing or failed.
final class Join {
    private struct Link: Decodable { let ssid: String, pass: String, ip: String }

    private let wifi = CWWiFiClient.shared().interface()
    private let lock = NSCondition()
    private var lines: [String] = []
    private var ended = false

    func run() -> Never {
        signal(SIGPIPE, SIG_IGN) // Flash may be gone; the way home still has to be finished
        Thread.detachNewThread {
            while let line = readLine() { self.lock.withLock { self.lines.append(line); self.lock.signal() } }
            self.lock.withLock { self.ended = true; self.lock.signal() }
        }
        guard let first = next(within: 10), let link = try? JSONDecoder().decode(Link.self, from: Data(first.utf8)),
              let wifi, wifi.powerOn(), let name = wifi.interfaceName else { tell("failed"); exit(1) }
        let near = link.ip.split(separator: ".").dropLast().joined(separator: ".") + "."
        let before = address(name)
        guard let network = find(link.ssid, on: wifi) else { tell("missing"); exit(1) }
        tell("found")
        guard next(within: 5) == "go" else { exit(0) } // still where it was

        let linked = { self.address(name)?.hasPrefix(near) == true }
        let start = Date() // the phone waits 30 seconds for this computer
        var seen: CWNetwork? = network
        var why = ""
        for turn in 1...4 where Date().timeIntervalSince(start) < 9 {
            // Straight away, and again at once if it fails: after a few seconds macOS is back on the Wi-Fi it came from.
            if turn > 1 { usleep(300_000); seen = look(link.ssid, on: wifi) ?? seen }
            guard let seen else { continue }
            do { try wifi.associate(to: named(seen, link.ssid), password: link.pass); why = ""; break } catch { why += " \((error as NSError).code)" }
        }
        if !why.isEmpty && !linked() {
            // macOS's own tool, in case it gets through where this didn't. It can only take the password
            // as an argument, but that opens nothing else and is worthless in a minute.
            networksetup(12, "-setairportnetwork", name, link.ssid, link.pass)
        }
        guard wait(why.isEmpty ? 26 + start.timeIntervalSinceNow : 5, for: linked) else { // an address can take a while
            tell("failed\(why.isEmpty ? " no address" : why)")
            home(name, wifi, before, link.ssid, linked)
        }
        tell("joined")
        var gone = 0
        while true {
            if let word = next(within: 1) { if word == "leave" { break } } else if lock.withLock({ ended }) { break }
            gone = linked() ? 0 : gone + 1
            if gone >= 4 { break } // the phone switched it off or was carried away
        }
        home(name, wifi, before, link.ssid, linked)
    }

    /// Without the Location permission macOS leaves out the names of the networks it finds, and would then ask
    /// to join one without a name, which always fails. Flash has the name from the phone, so it puts it back.
    private func named(_ network: CWNetwork, _ ssid: String) -> CWNetwork {
        let read = NSSelectorFromString("scanRecord"), write = NSSelectorFromString("setScanRecord:")
        guard network.ssid == nil, network.responds(to: read), network.responds(to: write),
              let record = network.perform(read)?.takeUnretainedValue() as? NSDictionary else { return network }
        let full = NSMutableDictionary(dictionary: record)
        full["SSID"] = Data(ssid.utf8) as NSData
        full["SSID_STR"] = ssid as NSString
        network.perform(write, with: full)
        return network
    }

    /// macOS returns to a Wi-Fi it knows by itself once the phone's is gone. If it doesn't,
    /// turning Wi-Fi off and on makes it look again.
    private func home(_ name: String, _ wifi: CWInterface, _ before: String?, _ ssid: String, _ linked: @escaping () -> Bool) -> Never {
        networksetup(5, "-removepreferredwirelessnetwork", name, ssid) // macOS remembers what it joins; this one never comes back
        if before != nil || linked() {
            _ = wait(3) { !linked() }
            if !wait(linked() ? 0 : 5, for: { self.address(name) != nil && !linked() }) {
                try? wifi.setPower(false)
                usleep(700_000)
                try? wifi.setPower(true)
                if !wait(6, for: { wifi.powerOn() }) { try? wifi.setPower(true) }
                _ = wait(20) { self.address(name) != nil && !linked() }
            }
        }
        tell("home")
        exit(0)
    }

    private func networksetup(_ patience: TimeInterval, _ args: String...) {
        let tool = Process()
        tool.executableURL = URL(fileURLWithPath: "/usr/sbin/networksetup")
        tool.arguments = args
        tool.standardOutput = FileHandle.nullDevice
        tool.standardError = FileHandle.nullDevice
        guard (try? tool.run()) != nil else { return }
        if !wait(patience, for: { !tool.isRunning }) { tool.terminate() }
    }

    private func find(_ ssid: String, on wifi: CWInterface) -> CWNetwork? {
        for _ in 0..<5 {
            if let found = look(ssid, on: wifi) { return found }
            if lock.withLock({ ended }) { return nil }
            _ = try? wifi.scanForNetworks(withName: nil) // a fresh look; the search by name may answer from memory
            usleep(300_000)
        }
        return nil
    }

    private func look(_ ssid: String, on wifi: CWInterface) -> CWNetwork? {
        try? wifi.scanForNetworks(withName: ssid).max(by: { $0.rssiValue < $1.rssiValue })
    }

    private func next(within seconds: TimeInterval) -> String? {
        lock.withLock {
            let end = Date().addingTimeInterval(seconds)
            while lines.isEmpty && !ended { if !lock.wait(until: end) { break } }
            return lines.isEmpty ? nil : lines.removeFirst()
        }
    }

    private func wait(_ seconds: TimeInterval, for ready: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while true {
            if ready() { return true }
            if Date() >= end { return false }
            usleep(150_000)
        }
    }

    private func address(_ name: String) -> String? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        for item in sequence(first: list, next: { $0?.pointee.ifa_next }) {
            guard let a = item?.pointee, let sa = a.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET), String(cString: a.ifa_name) == name else { continue }
            var text = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            getnameinfo(sa, socklen_t(sa.pointee.sa_len), &text, socklen_t(text.count), nil, 0, NI_NUMERICHOST)
            let found = String(cString: text)
            if !found.hasPrefix("169.254.") { return found }
        }
        return nil
    }

    /// Unlike FileHandle, this doesn't crash when nobody is listening any more.
    private func tell(_ text: String) { let bytes = Array((text + "\n").utf8); _ = Darwin.write(1, bytes, bytes.count) }
}

let args = CommandLine.arguments
switch args.dropFirst().first {
case "beacon": Beacon().run()
case "join": Join().run()
case "finder" where args.count == 5: finder(args[2], URL(fileURLWithPath: args[3], isDirectory: true), URL(fileURLWithPath: args[4], isDirectory: true))
default: say("usage: flash-helper beacon | join | finder status|add|remove <app> <button>"); exit(2)
}
