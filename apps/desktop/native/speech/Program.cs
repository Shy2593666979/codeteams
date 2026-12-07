using System;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Windows.Globalization;
using Windows.Foundation;
using Windows.Media.SpeechRecognition;

// One process per dictation session. Only final text crosses stdout; no audio is saved.
internal static class Program
{
    private static readonly object OutputLock = new object();
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    private static void Emit(object value)
    {
        lock (OutputLock) { Console.WriteLine(Json.Serialize(value)); Console.Out.Flush(); }
    }

    private static Task<T> AsTask<T>(IAsyncOperation<T> operation)
    {
        var completion = new TaskCompletionSource<T>();
        operation.Completed = (result, status) =>
        {
            try { completion.TrySetResult(result.GetResults()); }
            catch (Exception error) { completion.TrySetException(error); }
        };
        return completion.Task;
    }

    private static Task AsTask(IAsyncAction operation)
    {
        var completion = new TaskCompletionSource<bool>();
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
        if (args.Length > 0 && args[0] == "--probe")
        {
            var languages = SpeechRecognizer.SupportedTopicLanguages;
            var tags = new System.Collections.Generic.List<string>();
            foreach (var language in languages) tags.Add(language.LanguageTag);
            Emit(new { type = "capabilities", languages = tags });
            return;
        }
        var check = args.Length > 0 && args[0] == "--check";
        var tag = check ? (args.Length > 1 ? args[1] : "zh-CN") : (args.Length > 0 ? args[0] : "zh-CN");
        using (var recognizer = new SpeechRecognizer(new Language(tag)))
        {
            recognizer.Constraints.Add(new SpeechRecognitionTopicConstraint(SpeechRecognitionScenario.Dictation, "dictation"));
            var compilation = await AsTask(recognizer.CompileConstraintsAsync());
            if (compilation.Status != SpeechRecognitionResultStatus.Success)
                throw new InvalidOperationException("Speech constraints: " + compilation.Status);
            if (check) { Emit(new { type = "ready", language = tag }); return; }

            var session = recognizer.ContinuousRecognitionSession;
            var completed = new TaskCompletionSource<bool>();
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
            var command = Task.Run(() => Console.ReadLine());
            var winner = await Task.WhenAny(command, completed.Task);
            if (winner == command)
            {
                var line = await command;
                if (line == "stop") await AsTask(session.StopAsync());
                else await AsTask(session.CancelAsync());
            }
            Emit(new { type = "stopped" });
        }
    }
}
