// Runs start.sh in a small Linux of its own, which ends with it. init.c is the other side.
//   gander-machine check: ends with 0 when this Mac can start one
//   gander-machine run --user 501:20 --processes 512 --folder <place> [--share <folder> <place>] [--capability CHOWN] [--variable A=1] -- <words of start.sh>
// stdin, stdout and stderr are those of start.sh, and SIGINT goes to it. The machine has no network, and can only read the folders.
import Foundation
import Virtualization

/// As Docker does when it cannot start a container.
func fail(_ why: String) -> Never {
  fputs("\(why)\n", stderr)
  exit(125)
}

/// The kernel has room for no more of them.
let MAX_PROCESSORS = 16
/// macOS only gives the machine what it uses.
let MEMORY: UInt64 = 4 << 30
/// It takes a quarter of a second, and more on a Mac with a lot of work.
let START_SECONDS = 30.0

func text(_ word: [UInt8]) -> String { String(decoding: word, as: UTF8.self) }

struct Plan {
  /// As they came. A String would change the bytes that are not UTF-8, and those of an exploit are not.
  typealias Word = [UInt8]
  var user: [Word] = [], processes: Word = [], folder: Word = []
  var capabilities: [Word] = [], variables: [Word] = [], shares: [(folder: Word, place: Word)] = [], words: [Word] = []

  init(_ arguments: ArraySlice<Word>) {
    var left = arguments
    func next() -> Word { left.popFirst() ?? [] }
    while let option = left.popFirst() {
      switch text(option) {
      case "--user": user = next().split(separator: UInt8(ascii: ":")).map(Array.init)
      case "--processes": processes = next()
      case "--folder": folder = next()
      case "--share": shares.append((next(), next()))
      case "--capability": capabilities.append(next())
      case "--variable": variables.append(next())
      case "--": words = Array(left); left = []
      default: fail("gander-machine does not know \(text(option))")
      }
    }
  }

  /// What `init` reads.
  var bytes: [UInt8] {
    func count(_ all: Int) -> [Word] { [Array(String(all).utf8)] }
    var all = user + [processes, folder, Array(capabilities.joined(separator: [UInt8(ascii: ",")]))]
    all += count(shares.count) + shares.map(\.place)
    all += count(variables.count) + variables + words
    return Array(all.joined(separator: [0])) + [0]
  }
}

func configure(_ plan: Plan) throws -> VZVirtualMachineConfiguration {
  let here = Bundle.main.executableURL!.resolvingSymlinksInPath().deletingLastPathComponent()
  let configuration = VZVirtualMachineConfiguration()
  configuration.cpuCount = min(ProcessInfo.processInfo.activeProcessorCount, MAX_PROCESSORS, VZVirtualMachineConfiguration.maximumAllowedCPUCount)
  configuration.memorySize = min(MEMORY, VZVirtualMachineConfiguration.maximumAllowedMemorySize)
  let loader = VZLinuxBootLoader(kernelURL: here.appendingPathComponent("kernel"))
  loader.commandLine = "root=/dev/vda ro rootfstype=squashfs init=/init panic=-1 quiet"
  configuration.bootLoader = loader
  configuration.storageDevices = [VZVirtioBlockDeviceConfiguration(attachment: try VZDiskImageStorageDeviceAttachment(url: here.appendingPathComponent("disk"), readOnly: true))]
  configuration.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
  configuration.socketDevices = [VZVirtioSocketDeviceConfiguration()]
  let shares = VZVirtioFileSystemDeviceConfiguration(tag: "shares")
  shares.share = VZMultipleDirectoryShare(directories: Dictionary(uniqueKeysWithValues: plan.shares.enumerated().map { (String($0), VZSharedDirectory(url: URL(fileURLWithPath: text($1.folder)), readOnly: true)) }))
  configuration.directorySharingDevices = [shares]
  try configuration.validate()
  return configuration
}

@discardableResult func writeAll(_ bytes: UnsafeRawBufferPointer, to fd: Int32) -> Bool {
  var left = bytes
  while !left.isEmpty {
    let sent = write(fd, left.baseAddress, left.count)
    if sent < 0 && errno == EINTR { continue }
    if sent <= 0 { return false }
    left = UnsafeRawBufferPointer(rebasing: left[sent...])
  }
  return true
}

func carry(from: Int32, to: Int32, atEnd: @escaping () -> Void) {
  Thread.detachNewThread {
    let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: 65536, alignment: 16)
    while true {
      let size = read(from, buffer.baseAddress, buffer.count)
      if size < 0 && errno == EINTR { continue }
      if size <= 0 || !writeAll(UnsafeRawBufferPointer(rebasing: buffer[..<size]), to: to) { break }
    }
    atEnd()
  }
}

/// The connections that `init` opens, one for each port.
final class Doors: NSObject, VZVirtioSocketListenerDelegate, VZVirtualMachineDelegate {
  private var control: Int32 = -1
  private var opened: [UInt32: VZVirtioSocketConnection] = [:]
  /// What goes to `init`, in its order. It waits until there is a connection. Not the main queue, because a long plan does not fit in the
  /// connection before `init` reads it.
  private let toControl = DispatchQueue(label: "control")
  /// stdout and stderr, until they were read to their end.
  private let outputs = DispatchGroup()
  var isOpen: Bool { !opened.isEmpty }

  init(_ plan: [UInt8]) {
    toControl.suspend()
    super.init()
    toControl.async { [self] in
      withUnsafeBytes(of: Int32(plan.count)) { _ = writeAll($0, to: control) }
      plan.withUnsafeBytes { _ = writeAll($0, to: control) }
    }
    outputs.enter()
    outputs.enter()
  }

  func listener(_ listener: VZVirtioSocketListener, shouldAcceptNewConnection connection: VZVirtioSocketConnection, from device: VZVirtioSocketDevice) -> Bool {
    let port = connection.destinationPort, fd = connection.fileDescriptor
    guard connection.sourcePort == port else { return false } // the program tries it. Only `init` can have that number
    guard opened[port] == nil else { fail("the virtual machine stopped and started again") }
    opened[port] = connection
    switch port {
    case 1:
      control = fd
      toControl.resume()
      Thread.detachNewThread { [outputs] in
        var code: UInt8 = 0, got = -1
        repeat { got = read(fd, &code, 1) } while got < 0 && errno == EINTR
        if got != 1 { fail("the virtual machine stopped") }
        outputs.wait()
        exit(Int32(code))
      }
    case 2: carry(from: 0, to: fd) { connection.close() }
    default: carry(from: fd, to: Int32(port) - 2) { [outputs] in outputs.leave() }
    }
    return true
  }

  func send(signal: UInt8) {
    toControl.async { [self] in withUnsafeBytes(of: signal) { _ = writeAll($0, to: control) } }
  }

  func guestDidStop(_ machine: VZVirtualMachine) { fail("the virtual machine stopped") }
  func virtualMachine(_ machine: VZVirtualMachine, didStopWithError error: Error) { fail("the virtual machine stopped: \(error.localizedDescription)") }
}

let arguments = (1..<Int(CommandLine.argc)).map { Array(UnsafeBufferPointer(start: CommandLine.unsafeArgv[$0]!, count: strlen(CommandLine.unsafeArgv[$0]!))).map(UInt8.init(bitPattern:)) }
let action = arguments.first.map(text)
guard VZVirtualMachine.isSupported else { fail("this Mac cannot start virtual machines") }
let plan = Plan(action == "run" ? arguments.dropFirst() : [])
let configuration: VZVirtualMachineConfiguration
do { configuration = try configure(plan) } catch { fail("macOS does not take the virtual machine: \(error.localizedDescription)") }
if action == "check" { exit(0) }

signal(SIGPIPE, SIG_IGN)
signal(SIGINT, SIG_IGN)
let machine = VZVirtualMachine(configuration: configuration)
let doors = Doors(plan.bytes)
machine.delegate = doors
let interrupts = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
interrupts.setEventHandler { doors.send(signal: UInt8(SIGINT)) }
interrupts.resume()
let listener = VZVirtioSocketListener()
listener.delegate = doors
for port in 1...4 { (machine.socketDevices[0] as! VZVirtioSocketDevice).setSocketListener(listener, forPort: UInt32(port)) }
machine.start { if case .failure(let error) = $0 { fail("macOS cannot start the virtual machine: \(error.localizedDescription)") } }
DispatchQueue.main.asyncAfter(deadline: .now() + START_SECONDS) { if !doors.isOpen { fail("the virtual machine did not start after \(Int(START_SECONDS)) seconds") } }
dispatchMain()
