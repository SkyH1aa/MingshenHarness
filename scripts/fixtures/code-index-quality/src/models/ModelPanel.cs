public enum ModelState {
    Ready,
    Loading
}

public class ModelPanel
{
    public string LoadModelStatus(string model)
    {
        var profile = load_model_profile(model);
        return profile;
    }

    private string load_model_profile(string model)
    {
        return "model:" + model;
    }

    public ModelState RefreshModelPanel()
    {
        return ModelState.Ready;
    }
}

public static class ModelPanelFactory
{
    public static ModelPanel CreateModelPanel()
    {
        return new ModelPanel();
    }
}
