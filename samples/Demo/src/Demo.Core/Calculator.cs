namespace Demo.Core;

public static class Calculator
{
    public static int Add(int a, int b) => a + b;

    public static int Divide(int a, int b)
    {
        if (b == 0) throw new DivideByZeroException("Cannot divide by zero.");
        return a / b;
    }

    public static string Describe(int value) => value switch
    {
        < 0 => "negative",
        0 => "zero",
        _ => "positive"
    };
}
