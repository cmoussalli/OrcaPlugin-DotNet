using Demo.Core;

namespace Demo.Tests;

public class UnitTest1
{
    [Fact]
    public void Test1()
    {
        Assert.Equal(4, Calculator.Add(2, 2));
    }
}

public class CalculatorTests
{
    [Theory]
    [InlineData(1, 2, 3)]
    [InlineData(-1, 1, 0)]
    public void Add_ReturnsTheSum(int a, int b, int expected)
    {
        Assert.Equal(expected, Calculator.Add(a, b));
    }

    [Fact]
    public void Divide_ByZero_Throws()
    {
        Assert.Throws<DivideByZeroException>(() => Calculator.Divide(1, 0));
    }

    [Fact(Skip = "Shows a skipped test in the Test Explorer")]
    public void Describe_IsPending()
    {
        Assert.Equal("zero", Calculator.Describe(0));
    }
}
