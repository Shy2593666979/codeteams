using System;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Windows.Globalization;
using Windows.Foundation;
using Windows.Media.SpeechRecognition;
using Sapi = System.Speech.Recognition;
using System.Runtime.InteropServices;

// One process per dictation session. Only final text crosses stdout; no audio is saved.
internal static class Program
{
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyboardInput { public ushort key, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput { public int x, y; public uint data, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)]
    private struct InputData { [FieldOffset(0)] public KeyboardInput keyboard; [FieldOffset(0)] public MouseInput mouse; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint type; public InputData data; }
    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    private static Input Key(ushort key, bool up) {
        return new Input { type = 1, data = new InputData { keyboard = new KeyboardInput { key = key, flags = up ? 2u : 0u } } };
    }

    private static void OpenVoiceTyping(string window)
    {
        ulong handle;
        if (!UInt64.TryParse(window, out handle) || handle == 0 || GetForegroundWindow().ToInt64() != unchecked((long)handle))
            throw new InvalidOperationException("Focus the CodeTeams text field before opening Windows voice typing.");
        var inputs = new[] { Key(0x5B, false), Key(0x48, false), Key(0x48, true), Key(0x5B, true) };
        if (SendInput(4, inputs, Marshal.SizeOf(typeof(Input))) != 4) {
            var error = Marshal.GetLastWin32Error();
            SendInput(2, new[] { Key(0x48, true), Key(0x5B, true) }, Marshal.SizeOf(typeof(Input)));
            throw new System.ComponentModel.Win32Exception(error, "Could not open Windows voice typing. Press Win+H in the text field.");
        }
        Emit(new { type = "opened" });
    }
    private static readonly object OutputLock = new object();
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    private static void Emit(object value)
    {
        lock (OutputLock) { Console.WriteLine(Json.Serialize(value)); Console.Out.Flush(); }
    }

    private static Task<T> AsTask<T>(IAsyncOperation<T> operation)
    {
        var completion = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        operation.Completed = (result, status) =>
        {
            try { completion.TrySetResult(result.GetResults()); }
            catch (Exception error) { completion.TrySetException(error); }
        };
        return completion.Task;
    }

    private static Task AsTask(IAsyncAction operation)
    {
        var completion = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        operation.Completed = (result, status) =>
        {
            try { result.GetResults(); completion.TrySetResult(true); }
            catch (Exception error) { completion.TrySetException(error); }
        };
        return completion.Task;
    }

    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        Console.InputEncoding = new UTF8Encoding(false);
        try { Run(args).GetAwaiter().GetResult(); return 0; }
        catch (Exception error)
        {
            Emit(new { type = "error", message = error.Message, code = error.HResult });
            return 1;
        }
    }

    private static async Task Run(string[] args)
    {
        if (args.Length == 1 && args[0] == "--check-voice-typing") {
            Emit(new { type = "ready", inputSize = Marshal.SizeOf(typeof(Input)), backend = "windows-voice-typing" });
            return;
        }
        if (args.Length == 2 && args[0] == "--voice-typing") { OpenVoiceTyping(args[1]); return; }
        if (args.Length > 0 && args[0] == "--probe")
        {
            var languages = SpeechRecognizer.SupportedTopicLanguages;
            var tags = new System.Collections.Generic.List<string>();
            foreach (var language in languages) tags.Add(language.LanguageTag);
            Emit(new { type = "capabilities", languages = tags });
            return;
        }
        // Exercise the exact stdin/stdout protocol without opening a microphone.
        if (args.Length > 0 && args[0] == "--check-stop")
        {
            Emit(new { type = "listening" });
            if (Console.ReadLine() == "stop") Emit(new { type = "stop-received" });
            Emit(new { type = "stopped" });
            return;
        }
        var check = args.Length > 0 && args[0] == "--check";
        var wave = args.Length > 0 && args[0] == "--recognize-wave";
        var tag = check || wave ? (args.Length > 1 ? args[1] : "zh-CN") : (args.Length > 0 ? args[0] : "zh-CN");
        // Desktop dictation uses an installed local engine when available. WinRT's
        // topic constraint uses a remote service; initialization alone cannot test it.
        foreach (var engine in Sapi.SpeechRecognitionEngine.InstalledRecognizers())
        {
            if (String.Equals(engine.Culture.Name, tag, StringComparison.OrdinalIgnoreCase))
            {
                await RunLocal(engine, check, wave ? args[2] : null);
                return;
            }
        }
        if (wave) throw new InvalidOperationException("No local dictation engine installed for " + tag);
        using (var recognizer = new SpeechRecognizer(new Language(tag)))
        {
            recognizer.Constraints.Add(new SpeechRecognitionTopicConstraint(SpeechRecognitionScenario.Dictation, "dictation"));
            var compilation = await AsTask(recognizer.CompileConstraintsAsync());
            if (compilation.Status != SpeechRecognitionResultStatus.Success)
                throw new InvalidOperationException("Speech constraints: " + compilation.Status);
            if (check) { Emit(new { type = "ready", language = tag }); return; }

            var session = recognizer.ContinuousRecognitionSession;
            var completed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            session.ResultGenerated += (sender, e) =>
            {
                if (e.Result.Status == SpeechRecognitionResultStatus.Success && !String.IsNullOrWhiteSpace(e.Result.Text))
                    Emit(new { type = "result", text = e.Result.Text });
            };
            session.Completed += (sender, e) =>
            {
                if (e.Status != SpeechRecognitionResultStatus.Success)
                    Emit(new { type = "error", message = "Speech recognition: " + e.Status, code = 0 });
                completed.TrySetResult(true);
            };
            await AsTask(session.StartAsync());
            Emit(new { type = "listening" });
            var command = Task.Factory.StartNew(() => Console.ReadLine(),
                System.Threading.CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            var winner = await Task.WhenAny(command, completed.Task);
            if (winner == command)
            {
                var line = await command;
                if (line == "stop")
                {
                    Emit(new { type = "stop-received" });
                    // Completed may arrive while StopAsync is still unwinding. Do not
                    // run disposal inline on a WinRT completion callback thread.
                    var stop = AsTask(session.StopAsync());
                    var end = await Task.WhenAny(stop, completed.Task);
                    await end;
                    // Observe a late failure even if the session-ended event won.
                    if (end != stop) stop.ContinueWith(task => { var ignored = task.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
                }
                else await AsTask(session.CancelAsync());
            }
            Emit(new { type = "stopped" });
        }
    }

    private static async Task RunLocal(Sapi.RecognizerInfo engine, bool check, string wavePath)
    {
        using (var recognizer = new Sapi.SpeechRecognitionEngine(engine))
        {
            recognizer.LoadGrammar(new Sapi.DictationGrammar());
            if (check) { Emit(new { type = "ready", language = engine.Culture.Name, backend = "local" }); return; }
            var completed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            recognizer.SpeechRecognized += (sender, e) =>
            {
                if (!String.IsNullOrWhiteSpace(e.Result.Text)) Emit(new { type = "result", text = e.Result.Text });
            };
            recognizer.RecognizeCompleted += (sender, e) =>
            {
                if (e.Error != null) completed.TrySetException(e.Error);
                else completed.TrySetResult(true);
            };
            if (wavePath == null) recognizer.SetInputToDefaultAudioDevice();
            else recognizer.SetInputToWaveFile(wavePath);
            recognizer.RecognizeAsync(Sapi.RecognizeMode.Multiple);
            Emit(new { type = "listening", backend = "local" });
            var command = Task.Factory.StartNew(() => Console.ReadLine(),
                System.Threading.CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            var end = await Task.WhenAny(command, completed.Task);
            if (end == command && !completed.Task.IsCompleted)
            {
                var line = await command;
                if (line == "stop")
                {
                    Emit(new { type = "stop-received" });
                    recognizer.RecognizeAsyncStop();
                }
                else if (wavePath == null || line != null) recognizer.RecognizeAsyncCancel();
            }
            await completed.Task;
            Emit(new { type = "stopped" });
        }
    }
}
