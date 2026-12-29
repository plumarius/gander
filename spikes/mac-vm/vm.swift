// Runs what `docker run` would, in a virtual machine of its own that ends with the program. It takes the words that gander gives
// to Docker, so gander uses it when its folder is the first one of PATH and its name is `docker`.
// VM_TIMES=1: says when each step was done. VM_LOG=1: shows what the kernel writes. VM_CPUS, VM_MEMORY (in MB): the size of the machine.
import Foundation
import Virtualization

let began = DispatchTime.now().uptimeNanoseconds
let settings = ProcessInfo.processInfo.environment
func mark(_ what: String) {
  if settings["VM_TIMES"] != nil { fputs(String(format: "[%7.1f ms] %@\n", Double(DispatchTime.now().uptimeNanoseconds - began) / 1e6, what), stderr) }
}
func fail(_ why: String) -> Never { fputs("vm: \(why)\n", stderr); exit(125) }

// ---- the words of Docker
var words = Array(CommandLine.arguments.dropFirst())
guard let action = words.first else { fail("usage: docker run ...") }
if action != "run" { exit(action == "image" || action == "pull" || action == "ps" ? 0 : 1) }
words.removeFirst()

func fields(_ line: String) -> [String] { // of CSV
  var all = [""], isQuoted = false, before: Character = ","
  for each in line {
    defer { before = each }
    if each == "\"" { if !isQuoted && before == "\"" { all[all.count - 1].append(each) }; isQuoted.toggle() } else if each == "," && !isQuoted { all.append("") } else { all[all.count - 1].append(each) }
  }
  return all
}
let CAPABILITIES = ["CHOWN": 0, "DAC_OVERRIDE": 1, "FOWNER": 3, "KILL": 5, "SETGID": 6, "SETUID": 7, "SYS_CHROOT": 18]
var user = "0", group = "0", processes = "512", folder = "/", capabilities: UInt64 = 0
var variables: [String] = [], mounts: [(from: String, to: String)] = []
while let word = words.first, word.hasPrefix("-") {
  words.removeFirst()
  let parts = word.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
  let value = parts.count > 1 ? parts[1] : ""
  switch parts[0] {
  case "--user": let ids = value.split(separator: ":").map(String.init); (user, group) = (ids[0], ids[1])
  case "--pids-limit": processes = value
  case "--workdir": folder = value
  case "--env": variables.append(value)
  case "--cap-add": guard let bit = CAPABILITIES[value] else { fail("unknown capability \(value)") }; capabilities |= 1 << UInt64(bit)
  case "--mount":
    let about = Dictionary(uniqueKeysWithValues: fields(value).map { part in let pair = part.split(separator: "=", maxSplits: 1).map(String.init); return (pair[0], pair.count > 1 ? pair[1] : "") })
    mounts.append((about["source"]!, about["target"]!))
  case "--rm", "-i", "--network", "--cap-drop", "--security-opt", "--tmpfs", "--sysctl": break // the machine is always so
  default: fail("unknown option \(word)")
  }
}
words.removeFirst() // the image
// A folder goes before those that are inside of it, or it would hide them.
mounts.sort { $0.to.count < $1.to.count }
let plan = [user, group, processes, folder, String(capabilities), String(mounts.count)] + mounts.map(\.to) + [String(variables.count)] + variables + words
var planBytes = Data(plan.flatMap { Array($0.utf8) + [0] })

// ---- the machine
let here = URL(fileURLWithPath: Bundle.main.executablePath!).resolvingSymlinksInPath().deletingLastPathComponent()
let configuration = VZVirtualMachineConfiguration()
configuration.cpuCount = Int(settings["VM_CPUS"] ?? "4")!
configuration.memorySize = UInt64(settings["VM_MEMORY"] ?? "1024")! << 20
let loader = VZLinuxBootLoader(kernelURL: here.appendingPathComponent("Image"))
loader.commandLine = "root=/dev/vda ro rootfstype=squashfs init=/init panic=-1" + (settings["VM_LOG"] != nil ? " console=hvc0" : " quiet")
configuration.bootLoader = loader
configuration.platform = VZGenericPlatformConfiguration()
do {
  configuration.storageDevices = [VZVirtioBlockDeviceConfiguration(attachment: try VZDiskImageStorageDeviceAttachment(url: here.appendingPathComponent("disk.squashfs"), readOnly: true))]
} catch { fail("disk: \(error.localizedDescription)") }
configuration.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
configuration.socketDevices = [VZVirtioSocketDeviceConfiguration()]
if !mounts.isEmpty {
  let shares = VZVirtioFileSystemDeviceConfiguration(tag: "shares")
  shares.share = VZMultipleDirectoryShare(directories: Dictionary(uniqueKeysWithValues: mounts.enumerated().map { (String($0), VZSharedDirectory(url: URL(fileURLWithPath: $1.from), readOnly: true)) }))
  configuration.directorySharingDevices = [shares]
}
if settings["VM_LOG"] != nil {
  let console = VZVirtioConsoleDeviceSerialPortConfiguration()
  console.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: nil, fileHandleForWriting: .standardError)
  configuration.serialPorts = [console]
}
do { try configuration.validate() } catch { fail("configuration: \(error.localizedDescription)") }

// ---- the connections
func writeAll(_ fd: Int32, _ bytes: UnsafeRawPointer, _ size: Int) -> Bool {
  var sent = 0
  while sent < size {
    let now = write(fd, bytes + sent, size - sent)
    if now < 0 && errno == EINTR { continue }
    if now <= 0 { return false }
    sent += now
  }
  return true
}
func carry(from: Int32, to: Int32, first: String? = nil, atEnd: @escaping () -> Void) {
  Thread.detachNewThread {
    let buffer = UnsafeMutableRawPointer.allocate(byteCount: 65536, alignment: 16)
    var said = first
    while true {
      let size = read(from, buffer, 65536)
      if size < 0 && errno == EINTR { continue }
      if size <= 0 { break }
      if let text = said { mark(text); said = nil }
      if !writeAll(to, buffer, size) { break }
    }
    atEnd()
  }
}

let outputs = DispatchGroup() // the machine ends when both were read to their end
outputs.enter(); outputs.enter()
var control: Int32 = -1
var early: [UInt8] = [] // signals that came before the machine was there

final class Doors: NSObject, VZVirtioSocketListenerDelegate, VZVirtualMachineDelegate {
  var kept: [VZVirtioSocketConnection] = []
  func listener(_ listener: VZVirtioSocketListener, shouldAcceptNewConnection connection: VZVirtioSocketConnection, from device: VZVirtioSocketDevice) -> Bool {
    // Each port is for `init`, once. The program inside could try them too.
    if kept.contains(where: { $0.destinationPort == connection.destinationPort }) { return false }
    kept.append(connection)
    let fd = connection.fileDescriptor
    switch connection.destinationPort {
    case 1:
      mark("init runs")
      var size = Int32(planBytes.count)
      _ = writeAll(fd, &size, 4)
      planBytes.withUnsafeBytes { _ = writeAll(fd, $0.baseAddress!, $0.count) }
      control = fd
      for each in early { var one = each; _ = writeAll(fd, &one, 1) }
      Thread.detachNewThread {
        var code: UInt8 = 125
        _ = read(fd, &code, 1)
        mark("the program ended")
        outputs.wait()
        mark("all was read")
        exit(Int32(code))
      }
    case 2:
      carry(from: 0, to: fd) { connection.close() }
    case 3:
      carry(from: fd, to: 1, first: "first bytes for the debugger") { outputs.leave() }
    default:
      carry(from: fd, to: 2, first: "first output of the program") { outputs.leave() }
    }
    return true
  }
  func guestDidStop(_ machine: VZVirtualMachine) { fail("the machine stopped") }
  func virtualMachine(_ machine: VZVirtualMachine, didStopWithError error: Error) { fail("the machine stopped: \(error.localizedDescription)") }
}

signal(SIGPIPE, SIG_IGN)
let signals = [SIGINT, SIGTERM, SIGHUP].map { number in
  signal(number, SIG_IGN)
  let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
  source.setEventHandler { var one = UInt8(number); if control < 0 { early.append(one) } else { _ = writeAll(control, &one, 1) } }
  source.resume()
  return source
}
let machine = VZVirtualMachine(configuration: configuration)
let doors = Doors()
machine.delegate = doors
let listener = VZVirtioSocketListener()
listener.delegate = doors
let device = machine.socketDevices[0] as! VZVirtioSocketDevice
for port in 1...4 { device.setSocketListener(listener, forPort: UInt32(port)) }
mark("start")
machine.start { result in
  if case .failure(let error) = result { fail("start: \(error)") }
  mark("the machine started")
}
dispatchMain()
