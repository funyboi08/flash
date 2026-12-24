// The Flash button in Finder's toolbar. Finder draws a tile around an app's own icon, so this little app stands there
// instead: its icon is a round piece of glass, and it hands on to Flash whatever is dropped on it. helper.swift puts it together.
import AppKit

final class Button: NSObject, NSApplicationDelegate {
    private var passed = false

    func application(_ app: NSApplication, open files: [URL]) { pass(files) }
    func applicationDidFinishLaunching(_ note: Notification) { if !passed { pass([]) } } // only clicked

    private func pass(_ files: [URL]) {
        passed = true
        let saved = (Bundle.main.object(forInfoDictionaryKey: "FlashApp") as? String).map { URL(fileURLWithPath: $0, isDirectory: true) }
        guard let flash = saved.flatMap({ (try? $0.checkResourceIsReachable()) == true ? $0 : nil })
                ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: "app.flash.desktop") else { return sorry("Flash isn’t on this Mac any more.") }
        let how = NSWorkspace.OpenConfiguration()
        let done = { (_: NSRunningApplication?, error: Error?) in
            DispatchQueue.main.async { if let error { self.sorry(error.localizedDescription) } else { NSApp.terminate(nil) } }
        }
        if files.isEmpty { NSWorkspace.shared.openApplication(at: flash, configuration: how, completionHandler: done) }
        else { NSWorkspace.shared.open(files, withApplicationAt: flash, configuration: how, completionHandler: done) }
    }

    private func sorry(_ why: String) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Flash can’t be opened"
        alert.informativeText = "\(why) To take this icon away, hold ⌘ and drag it out of the Finder window."
        alert.runModal()
        NSApp.terminate(nil)
    }
}

let button = Button()
NSApplication.shared.delegate = button
NSApplication.shared.run()
