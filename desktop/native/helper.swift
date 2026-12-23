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
enum Toolbar {
    static let item = "com.apple.finder.loc "

    static func contains(_ config: [String: Any], _ app: URL) -> Bool { index(config, app) != nil }

    private static func index(_ config: [String: Any], _ app: URL) -> Int? {
        for (key, value) in config["TB Item Plists"] as? [String: Any] ?? [:] {
            guard let text = (value as? [String: Any])?["_CFURLString"] as? String, let url = URL(string: text) else { continue }
            if url.standardizedFileURL.path == app.standardizedFileURL.path { return Int(key) }
        }
        return nil
    }

    static func adding(_ config: [String: Any], _ app: URL) -> [String: Any]? {
        guard var names = (config["TB Item Identifiers"] ?? config["TB Default Item Identifiers"]) as? [String], !contains(config, app) else { return nil }
        // Beside AirDrop when it is there, else before the search field.
        let at = names.firstIndex(of: "com.apple.finder.AirD").map { $0 + 1 } ?? names.lastIndex(of: "com.apple.finder.SRCH") ?? names.count
        names.insert(item, at: at)
        var plists = shifted(config, from: at, by: 1)
        plists["\(at)"] = ["_CFURLString": app.absoluteString, "_CFURLStringType": 15]
        return config.merging(["TB Item Identifiers": names, "TB Item Plists": plists]) { $1 }
    }

    static func removing(_ config: [String: Any], _ app: URL) -> [String: Any]? {
        guard let at = index(config, app), var names = config["TB Item Identifiers"] as? [String], names.indices.contains(at) else { return nil }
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

func finder(_ action: String, _ path: String) -> Never {
    // Tests point this at a scratch domain instead of the real Finder.
    let domain = (ProcessInfo.processInfo.environment["FLASH_FINDER_DOMAIN"] ?? "com.apple.finder") as CFString
    let key = "NSToolbar Configuration Browser" as CFString
    let app = URL(fileURLWithPath: path, isDirectory: true)
    CFPreferencesAppSynchronize(domain)
    guard let config = CFPreferencesCopyAppValue(key, domain) as? [String: Any] else { say("unknown"); exit(3) }
    switch action {
    case "status": say(Toolbar.contains(config, app) ? "there" : "missing")
    case "add", "remove":
        guard let new = action == "add" ? Toolbar.adding(config, app) : Toolbar.removing(config, app) else { say("unchanged"); exit(0) }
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
case "finder" where args.count == 4: finder(args[2], args[3])
default: say("usage: flash-helper beacon | join | finder status|add|remove <app>"); exit(2)
}
